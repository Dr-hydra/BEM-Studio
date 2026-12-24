"""Build Windows x64 packages locally, optionally signing the first-party executables."""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BUILD = ROOT / "build"
RUNTIME = ROOT / "runtime"
RELEASE = ROOT / "src-tauri/target/release"
OUT = ROOT / "artifacts"
PACKAGE = json.loads((ROOT / "package.json").read_bytes())
VERSION = PACKAGE["version"]
STEM = f"BEM-Studio-{VERSION}-win-x64"
CLI = ROOT / "node_modules/@tauri-apps/cli/tauri.js"


def run(*args, capture=False):
    cmd = list(map(str, args))
    if capture:
        return subprocess.check_output(cmd, cwd=ROOT, encoding="utf-8")
    print("+", *cmd, flush=True)
    subprocess.run(cmd, check=True, cwd=ROOT)


def notices():
    """Collect dependency metadata and original license text, without local build paths."""
    files = []
    cargo = json.loads(
        run(
            "cargo",
            "metadata",
            "--format-version",
            "1",
            "--offline",
            "--locked",
            "--filter-platform",
            "x86_64-pc-windows-msvc",
            "--manifest-path",
            "src-tauri/Cargo.toml",
            capture=True,
        )
    )
    for pkg in cargo["packages"]:
        if pkg.get("source"):
            files.append(
                ("Rust", pkg["name"], pkg["version"], pkg.get("license"), Path(pkg["manifest_path"]).parent)
            )
    modules = json.loads((ROOT / "package-lock.json").read_bytes())["packages"]
    for key, pkg in modules.items():
        if key and not pkg.get("dev") and not pkg.get("optional") and (ROOT / key).is_dir():
            files.append(
                ("Web", key.split("node_modules/")[-1], pkg["version"], pkg.get("license"), ROOT / key)
            )
    dest = RUNTIME / "notices" / "dependencies.txt"
    with dest.open("w", encoding="utf-8", newline="\n") as stream:
        for kind, name, version, license_id, directory in sorted(files, key=lambda row: row[:3]):
            print(
                "\n" + "=" * 80,
                kind,
                name,
                version,
                license_id or "See upstream package",
                sep="\n",
                file=stream,
            )
            for doc in sorted(directory.iterdir()):
                if doc.is_file() and re.match(
                    "^(licen[sc]e|copying|notice|copyright|unlicense)([.-]|$)", doc.name, re.IGNORECASE
                ):
                    print(doc.name, doc.read_text("utf-8", errors="replace"), sep="\n", file=stream)
    print(len(files), "dependency records")


def resources():
    allowed = {"bem-tools", "blender-community", "blender-official", "codex", "notices", "python", "skills", "uv"}
    expected = {name for name in json.loads((ROOT / "config/skills.json").read_bytes())["skills"]}
    actual = {x.parent.name for x in (RUNTIME / "skills").glob("*/SKILL.md")}
    if expected != actual or len(actual) != 17:
        raise ValueError("Unstaged skills: " + str(expected ^ actual))
    if {p.name for p in RUNTIME.iterdir()} != allowed:
        raise ValueError("Unexpected/missing top-level runtime files")
    for file in (RUNTIME / "bem-tools/catalog").rglob("*.json"):
        if re.search(
            rb'"(?:catalog_path|evidence_file|anchor_file)"\s*:\s*"[A-Za-z]:[/\\]', file.read_bytes()
        ):
            raise ValueError("Stage BEM Tools again to remove local evidence paths: " + file.name)
    for name in (
        "bem-tools/BetterEndfieldNext.BemConverter.exe",
        "codex/bin/codex.exe",
        "python/python.exe",
        "uv/uv.exe",
        "blender-official/launch.py",
        "blender-community/launch.py",
        "blender-official/session.py",
        "blender-community/session.py",
        "notices/Studio-AGPL-3.0.txt",
    ):
        if not (RUNTIME / name).is_file():
            raise FileNotFoundError(name)
    for f in sorted(RUNTIME.rglob("*")):
        if (
            f.is_symlink()
            or f.name in (".bem-cli.local", ".git", ".env", "auth.json", "studio.db", "__pycache__")
            or f.suffix.lower() in {".key", ".pdb", ".pemkey", ".pfx", ".p12", ".bem", ".blend", ".pyc"}
        ):
            raise ValueError("Unexpected file in resources: " + str(f))
        if f.is_file():
            yield f


def portable(exe, files):
    destination = OUT / f"{STEM}-portable.zip"
    with tempfile.TemporaryDirectory(dir=BUILD) as td:
        temp = Path(td) / destination.name
        with zipfile.ZipFile(temp, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=5) as z:
            z.write(exe, "BEM Studio/BEM Studio.exe")
            z.write(ROOT / "LICENSE", "BEM Studio/LICENSE.txt")
            z.write(ROOT / "docs/quickstart.md", "BEM Studio/使用指南.md")
            for file in files:
                z.write(file, "BEM Studio/" + file.relative_to(ROOT).as_posix())
        with zipfile.ZipFile(temp) as z:
            entries = z.infolist()
            if len(entries) != len(files) + 3 or len({e.filename.casefold() for e in entries}) != len(
                entries
            ):
                raise ValueError("Duplicate output paths")
            if z.testzip() is not None:
                raise ValueError("Portable archive could not be read back")
        temp.replace(destination)
    print(destination, destination.stat().st_size, "bytes")


def installer(signer=None):
    cfg = {
        "bundle": {
            "resources": {
                "../runtime/": "runtime/",
                "../docs/quickstart.md": "使用指南.md",
                "../LICENSE": "LICENSE.txt",
            }
        }
    }
    if signer:
        cfg["bundle"]["windows"] = {"nsis": {"installerHooks": signer.installer_hooks(BUILD)}}
    config = BUILD / "bundle.json"
    config.write_text(json.dumps(cfg, ensure_ascii=False), encoding="utf-8")
    run("node", CLI, "bundle", "--ci", "-b", "nsis", "--config", config)
    setup = next((RELEASE / "bundle/nsis").glob(f"*_{VERSION}_x64-setup.exe"))
    if setup.stat().st_size < 50_000_000:
        raise ValueError("Installer unexpectedly small. Verify runtime inclusion.")
    if signer:
        signer.sign(setup)
    target = OUT / f"{STEM}-setup.exe"
    shutil.copyfile(setup, target)
    print(target, target.stat().st_size, "bytes")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sign", action="store_true", help="Use the Windows release certificate from CurrentUser/My")
    parser.add_argument(
        "--reuse-build", action="store_true", help="Reuse a previously compiled Tauri executable"
    )
    parser.add_argument("--only", choices=("portable", "setup"))
    args = parser.parse_args()
    BUILD.mkdir(exist_ok=True)
    OUT.mkdir(exist_ok=True)
    os.environ.setdefault("CARGO_BUILD_JOBS", "3")
    if not args.reuse_build:
        # Strip absolute source locations in Rust diagnostics, including dependency paths.
        # Use unit separators so paths containing spaces remain a single compiler flag.
        flags = os.environ.get("CARGO_ENCODED_RUSTFLAGS", "").split("\x1f")
        if not any(flags):
            flags = os.environ.get("RUSTFLAGS", "").split()
        for path, label in [
            (Path.home(), "user"),
            (Path(os.environ.get("CARGO_HOME", Path.home() / ".cargo")), "cargo"),
            (ROOT, "studio"),
        ]:
            flags.append(f"--remap-path-prefix={path}={label}")
        os.environ["CARGO_ENCODED_RUSTFLAGS"] = "\x1f".join(flags)
        run("node", CLI, "build", "--no-bundle", "--ci", "--", "--locked")
    exe = RELEASE / "bem-studio.exe"
    if not exe.is_file():
        raise FileNotFoundError(exe)
    notices()
    files = list(resources())
    signer = None
    if args.sign:
        from windows_sign import BEM_EXECUTABLES, WindowsSigner

        signer = WindowsSigner()
        signer.sign(*(RUNTIME / path for path in BEM_EXECUTABLES))
    print(len(files), "runtime files")
    if args.only != "setup":
        if signer:
            with tempfile.TemporaryDirectory(dir=BUILD) as td:
                signed = Path(td) / "BEM Studio.exe"
                shutil.copyfile(exe, signed)
                signer.sign(signed)
                portable(signed, files)
        else:
            portable(exe, files)
    if args.only != "portable":
        installer(signer)


if __name__ == "__main__":
    main()
