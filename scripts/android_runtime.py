"""Assemble Studio's private Android toolchain. Never execute the guest on the host."""

from __future__ import annotations

import argparse
import importlib.util
import io
import json
import shutil
import tarfile
import tempfile
import time
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path, PurePosixPath
from typing import NamedTuple

import android_blender
import stage_tools

ROOT = Path(__file__).resolve().parents[1]
CACHE = ROOT / "build/android-cache"
ALPINE = "https://dl-cdn.alpinelinux.org/alpine/v3.24/main"
TERMUX = "https://packages.termux.dev/apt/termux-main/pool/main"
CODEX = "0.171.0"
# Only the shared libraries required by CPython, bash and BusyBox. The Python
# zstd extension is split from its standard library on Alpine.
PACKAGES = [
    "bash-5.3.9-r1",
    "busybox-1.37.0-r35",
    "ca-certificates-bundle-20261020-r0",
    "libbz2-1.0.8-r6",
    "libcrypto3-3.5.10-r0",
    "libexpat-2.11.0-r0",
    "libffi-3.8.3-r0",
    "libgcc-15.2.0-r5",
    "libncursesw-6.6_p20260516-r0",
    "libpanelw-6.6_p20260516-r0",
    "libssl3-3.5.10-r0",
    "libstdc++-15.2.0-r5",
    "mpdecimal-4.0.1-r0",
    "musl-1.2.6-r3",
    "ncurses-terminfo-base-6.6_p20260516-r0",
    "python3-3.14.11-r0",
    "python3-zstd-3.14.11-r0",
    "readline-8.3.3-r1",
    "sqlite-libs-3.54.1-r1",
    "xz-libs-5.8.5-r0",
    "zlib-1.4-r0",
    "zstd-libs-1.6.0-r1",
]


class Target(NamedTuple):
    abi: str
    arch: str
    flavor: str
    npm: str
    machine: int

    @property
    def cache(self):
        # Retain the existing ARM64 cache. The Alpine filenames alone do not
        # identify their architecture, so never reuse them for another ABI.
        return CACHE if self.abi == "arm64-v8a" else CACHE / self.abi

    @property
    def package(self):
        name = "package" if self.abi == "arm64-v8a" else "package-" + self.abi
        return ROOT / "build/android" / name

    def output(self, headless):
        return self.package.with_name(self.package.name + "-blender") if headless else self.package

    @property
    def urls(self):
        packages = [
            f"{TERMUX}/p/proot/proot_5.1.107.105_{self.arch}.deb",
            f"{TERMUX}/libt/libtalloc/libtalloc_2.6.0_{self.arch}.deb",
            f"{TERMUX}/liba/libandroid-shmem/libandroid-shmem_0.7_{self.arch}.deb",
            f"https://registry.npmjs.org/@openai/codex/-/codex-{CODEX}-linux-{self.npm}.tgz",
            *(f"{ALPINE}/{self.arch}/{p}.apk" for p in PACKAGES),
        ]
        # The ARM64 search helper in the upstream 0.171.0 tarball requires
        # glibc, unlike both codex and the static x64 rg. Ship Alpine's musl
        # build at the same guest path so code search works in this rootfs.
        if self.abi == DEFAULT_ABI:
            packages += [
                f"{ALPINE}/aarch64/pcre2-10.49-r0.apk",
                "https://dl-cdn.alpinelinux.org/alpine/v3.24/community/aarch64/ripgrep-15.1.0-r0.apk",
            ]
        return packages


DEFAULT_ABI = "arm64-v8a"
TARGETS = {
    DEFAULT_ABI: Target(DEFAULT_ABI, "aarch64", "arm64", "arm64", 183),
    "x86_64": Target("x86_64", "x86_64", "x86_64", "x64", 62),
}


def download(url, offline, cache=CACHE):
    path = cache / url.rsplit("/", 1)[-1]
    if path.is_file():
        return path
    if offline:
        raise FileNotFoundError(path)
    tmp = path.with_suffix(path.suffix + ".part")
    for attempt in range(3):
        try:
            with urllib.request.urlopen(url, timeout=100) as response, tmp.open("wb") as out:
                if not response.geturl().startswith("https://"):
                    raise ValueError("Unexpected download host protocol")
                shutil.copyfileobj(response, out, length=1024 * 512)
            tmp.replace(path)
            return path
        except OSError:
            if attempt == 2:
                raise
            time.sleep(2)


def deb_payload(path):
    with path.open("rb") as f:
        if f.read(8) != b"!<arch>\n":
            raise ValueError(path)
        while hdr := f.read(60):
            size = int(hdr[48:58])
            payload = f.read(size)
            if size % 2:
                f.read(1)
            if hdr.startswith(b"data.tar"):
                return tarfile.open(fileobj=io.BytesIO(payload))
    raise ValueError(path)


class Bundle:
    def __init__(self, out, data, target):
        self.target = target
        self.out = out
        self.lib = out / "jniLibs" / target.abi
        self.lib.mkdir(parents=True)
        self.data = data
        self.files = set()
        self.links = {}
        self.notices = []
        self.sources = target.urls

    def add(self, name, content):
        if name in self.files:
            return
        self.data.writestr(name, content)
        self.files.add(name)

    def check_elf(self, name, data):
        if data[:6] != b"\x7fELF\x02\x01" or int.from_bytes(data[18:20], "little") != self.target.machine:
            raise ValueError(f"Expected {self.target.abi} ELF: {name}")

    def executable(self, name, data):
        # The package manager installs executable code in nativeLibraryDir.
        # No executable extraction, chmod or dynamic code download on the phone.
        self.check_elf(name, data)
        (self.lib / name).write_bytes(data)

    def termux(self, path):
        with deb_payload(path) as archive:
            for member in archive:
                if not member.isfile():
                    continue
                name = PurePosixPath(member.name).name
                target = {
                    "proot": "libstudio_proot.so",
                    "loader": "libstudio_loader.so",
                    "libandroid-shmem.so": "libandroid-shmem.so",
                    "libtalloc.so.2.6.0": "libtalloc.so",
                }.get(name)
                if target:
                    self.executable(target, archive.extractfile(member).read())
                    self.files.add(target)
                if "/licenses/" in member.name:
                    self.add("licenses/" + path.stem + "/" + name, archive.extractfile(member).read())

    def codex(self, path):
        # App Server, search, code tools and the upstream Linux sandbox helper.
        entries = {
            "bin/codex": "libstudio_codex.so",
            "bin/codex-code-mode-host": "libstudio_code.so",
            "codex-resources/bwrap": "libstudio_bwrap.so",
        }
        if self.target.abi != DEFAULT_ABI:
            entries["codex-path/rg"] = "libstudio_rg.so"
        prefix = f"package/vendor/{self.target.arch}-unknown-linux-musl/"
        # Stream the upstream tar once, including its small layout manifest.
        with tarfile.open(path, "r|gz") as archive:
            for member in archive:
                if not member.isfile():
                    continue
                if member.name == "package/README.md":
                    self.add("licenses/codex/README.md", archive.extractfile(member).read())
                if not member.name.startswith(prefix):
                    continue
                name = member.name.removeprefix(prefix)
                if name == "codex-package.json":
                    self.add("linux/opt/codex/codex-package.json", archive.extractfile(member).read())
                if name not in entries:
                    continue
                lib = entries.pop(name)
                with archive.extractfile(member) as payload, (self.lib / lib).open("wb") as dest:
                    header = payload.read(20)
                    self.check_elf(member.name, header)
                    dest.write(header)
                    shutil.copyfileobj(payload, dest, length=1024 * 512)
                self.links["opt/codex/" + name] = "/.studio-lib/" + lib
        if entries:
            raise ValueError(f"Missing Codex files: {', '.join(entries)}")

    def alpine(self, path, *, blender=False):
        # Alpine v2 APKs concatenate signature, metadata and payload tar streams.
        with tarfile.open(path, ignore_zeros=True) as archive:
            for m in archive:
                p = PurePosixPath(m.name)
                if not p.parts or p.is_absolute() or ".." in p.parts:
                    continue
                name = str(p)
                if name == ".PKGINFO":
                    self.notices.append(archive.extractfile(m).read().decode("utf8", "replace"))
                if p.parts[0] not in ("bin", "lib", "usr", "etc", "sbin"):
                    continue
                if blender and not android_blender.include(name):
                    continue
                if name.startswith(("usr/share/man/", "usr/share/doc/", "usr/share/locale/")):
                    continue
                if m.issym() or m.islnk():
                    self.links[name] = m.linkname if m.issym() else "/" + m.linkname
                elif m.isfile():
                    content = archive.extractfile(m).read()
                    if name == "usr/bin/blender-headless":
                        self.executable("libstudio_blender.so", content)
                        self.links[name] = "/.studio-lib/libstudio_blender.so"
                    elif name == "usr/bin/rg":
                        self.executable("libstudio_rg.so", content)
                        self.links["opt/codex/codex-path/rg"] = "/.studio-lib/libstudio_rg.so"
                    elif content.startswith(b"\x7fELF"):
                        lib = f"libstudio_linux_{len(self.links):04d}.so"
                        self.executable(lib, content)
                        self.links[name] = "/.studio-lib/" + lib
                    else:
                        self.add("linux/" + name, content)

    def complete(self):
        for lib in ("libstudio_loader.so", "libstudio_proot.so", "libtalloc.so", "libandroid-shmem.so"):
            if lib not in self.files:
                raise ValueError("Missing " + lib)
        for key in (
            "bin/busybox",
            "usr/bin/python3.14",
            "bin/bash",
            "opt/codex/codex-path/rg",
            f"lib/ld-musl-{self.target.arch}.so.1",
        ):
            if key not in self.links:
                raise ValueError("Missing " + key)
        # Give each applet its conventional basename, including env and sh.
        for k in [
            "sh",
            "ash",
            "basename",
            "cat",
            "chmod",
            "cmp",
            "cp",
            "cut",
            "date",
            "dd",
            "df",
            "dirname",
            "du",
            "echo",
            "env",
            "expr",
            "false",
            "find",
            "grep",
            "head",
            "hostname",
            "id",
            "ln",
            "ls",
            "md5sum",
            "mkdir",
            "mktemp",
            "mv",
            "nice",
            "od",
            "paste",
            "printf",
            "pwd",
            "readlink",
            "realpath",
            "rm",
            "rmdir",
            "sed",
            "sleep",
            "sort",
            "stat",
            "tail",
            "tar",
            "tee",
            "test",
            "touch",
            "tr",
            "true",
            "uname",
            "uniq",
            "unzip",
            "wc",
            "which",
            "xargs",
            "yes",
            "gzip",
            "gunzip",
            "awk",
            "base64",
            "less",
            "whoami",
            "timeout",
            "diff",
            "seq",
            "split",
            "strings",
            "free",
            "nproc",
            "vi",
            "top",
            "ps",
            "kill",
        ]:
            self.links.setdefault("bin/" + k, "/bin/busybox")
        self.links["usr/bin/env"] = "/bin/busybox"
        self.links["usr/bin/rg"] = "/opt/codex/codex-path/rg"
        self.add("linux/etc/hosts", "127.0.0.1 localhost\n::1 localhost\n")
        self.add("linux/etc/passwd", "root:x:0:0:Studio:/root:/bin/bash\n")
        self.add("linux/etc/group", "root:x:0:\n")
        self.add("linux/etc/nsswitch.conf", "hosts: files dns\n")
        self.add("linux/usr/bin/bem-tools", '#!/bin/sh\nexec python3 -B /opt/bem/bem_tool.py "$@"\n')
        self.add("links.json", json.dumps(self.links, sort_keys=True))
        self.add("licenses/ALPINE.txt", "\n\n".join(self.notices))
        self.add("licenses/sources.txt", "\n".join(self.sources) + "\n")
        self.add("licenses/STUDIO.txt", (ROOT / "LICENSE").read_bytes())

    def tree(self, root, prefix):
        for p in sorted(root.rglob("*")):
            if (
                not p.is_file()
                or p.is_symlink()
                or "__pycache__" in p.parts
                or ".git" in p.parts
                or p.suffix in {".pyc", ".pyo", ".local", ".db"}
                or p.name.startswith(".env")
                or p.name in {"auth.json", ".bem-cli.local"}
            ):
                continue
            self.add(prefix + "/" + p.relative_to(root).as_posix(), p.read_bytes())

    def studio(self, be, offline):
        source = be / "tools/CustomModel"
        spec = importlib.util.spec_from_file_location(
            "bem_android", source / "android/package_android.py"
        )
        mod = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(mod)
        for path in mod.runtime_modules(source):
            self.add("bem-tools/" + path.name, path.read_bytes())
        self.add("bem-tools/bem_android.py", (source / "android/bem_android.py").read_bytes())
        with tempfile.TemporaryDirectory(dir=ROOT / "build/android") as tmp:
            cat = Path(tmp) / "catalog"
            shutil.copytree(source / "catalog", cat)
            stage_tools.portable_catalog(cat)
            self.tree(cat, "bem-tools/catalog")
        for folder in ("profiles", "examples"):
            self.tree(source / folder, "bem-tools/" + folder)
        # A clean Android checkout needs neither the Windows CLI nor desktop Python.
        # Reuse the existing pinned Blender Skills checkout when available.
        upstream = ROOT / "build/blender-skills"
        if upstream.is_dir() or not offline:
            upstream = stage_tools.fetch_skills()
        else:
            upstream = ROOT / "runtime"
        for skill in stage_tools.CONFIG["skills"]:
            path = upstream / "skills" / skill
            if skill == "bem-creator":
                path = source / "skills" / skill
            elif skill == "bem-catalog":
                path = ROOT / "skills" / skill
            if not (path / "SKILL.md").exists():
                raise FileNotFoundError(f"Prepare the Studio skills before packaging: {path}")
            self.tree(path, "skills/" + skill)
        for script in sorted((ROOT / "android/runtime").glob("*.py")):
            content = script.read_bytes()
            compile(content, script.name, "exec")
            self.add("blender-community/" + script.name, content)
        codex_license = ROOT / "runtime/notices/Codex-Apache.txt"
        if not codex_license.is_file():
            codex_license = download(
                f"https://raw.githubusercontent.com/openai/codex/rust-v{CODEX}/LICENSE", offline
            )
        self.add("licenses/Codex-Apache.txt", codex_license.read_bytes())
        self.add("licenses/Saira-OFL.txt", (ROOT / "src/ui/fonts/Saira-OFL.txt").read_bytes())
        license_file = upstream / "LICENSE"
        if not license_file.is_file():
            license_file = ROOT / "runtime/notices/Blender-Skills-MIT.txt"
        self.add("licenses/Blender-Skills-MIT.txt", license_file.read_bytes())
        self.add("licenses/blender-skills.txt", (ROOT / "config/skills.json").read_bytes())
        self.add(
            "licenses/origins.txt",
            "BEM Studio https://github.com/Dr-hydra/BEM-Studio\n"
            "BEM Tools https://github.com/Dr-hydra/Better-Endfield\n"
            f"Codex https://github.com/openai/codex/tree/rust-v{CODEX}\n"
            "PRoot https://github.com/termux/proot\n"
            "Android libraries https://github.com/termux/termux-packages\n"
            "Alpine packages https://gitlab.alpinelinux.org/alpine/aports/-/tree/3.24-stable\n",
        )


def stage(be, offline=False, only_fetch=False, abi=DEFAULT_ABI, headless=False):
    target = TARGETS[abi]
    target.cache.mkdir(exist_ok=True, parents=True)
    with ThreadPoolExecutor(6) as pool:
        paths = list(pool.map(lambda url: download(url, offline, target.cache), target.urls))
        if headless:
            cache = CACHE / "blender" / target.arch
            cache.mkdir(exist_ok=True, parents=True)
            urls = android_blender.urls(target.arch)
            blender_packages = list(pool.map(lambda url: download(url, offline, cache), urls))
    if only_fetch:
        return
    folder = ROOT / "build/android"
    folder.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=folder) as t:
        stage = Path(t) / "package"
        (stage / "assets").mkdir(parents=True)
        with zipfile.ZipFile(
            stage / "assets/studio.zip", "w", zipfile.ZIP_DEFLATED, compresslevel=6
        ) as data:
            b = Bundle(stage, data, target)
            for path in paths:
                if path.suffix == ".apk":
                    b.alpine(path)
                elif path.suffix == ".tgz":
                    b.codex(path)
                else:
                    b.termux(path)
            if headless:
                b.sources.extend(urls)
                for path in blender_packages:
                    b.alpine(path, blender=True)
                android_blender.finish(b)
            b.studio(be, offline)
            b.complete()
        final = target.output(headless)
        if final.exists():
            # Replace only the previous generated payload, never the source tree.
            if final.resolve().parent != folder.resolve() or final.is_symlink():
                raise ValueError(final)
            final.rename(Path(t) / "previous")
        stage.rename(final)
    return final


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--abi", choices=TARGETS, default=DEFAULT_ABI)
    parser.add_argument("--be", type=Path, default=ROOT.parent / "Better Endfield")
    parser.add_argument("--offline", action="store_true")
    parser.add_argument("--fetch", action="store_true")
    parser.add_argument(
        "--headless", action="store_true", help="Include Blender's background executable and resources"
    )
    opts = parser.parse_args()
    stage(opts.be, opts.offline, opts.fetch, opts.abi, opts.headless)
