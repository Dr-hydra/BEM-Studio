"""Assemble the pinned, relocatable Windows x64 Python and two Blender MCPs."""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path, PureWindowsPath
import shutil
import subprocess
import sys
import tempfile
from urllib.request import urlopen
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
OUTPUT = ROOT / "runtime"
BUILD = ROOT / "build"
CACHE = BUILD / "runtime-cache"
PYTHON = "3.14.11"
UV = "0.14.0"
COMMUNITY = "2.7.0"
OFFICIAL = "1.0.3"
WHEELS = HERE / "requirements-win64.txt"
OFFICIAL_PROJECT = "https://projects.blender.org/lab/blender_mcp"
OFFICIAL_DOWNLOAD = f"{OFFICIAL_PROJECT}/releases/download/v{OFFICIAL}"
SOURCES = {
    f"python-{PYTHON}-embed-amd64.zip": f"https://www.python.org/ftp/python/{PYTHON}",
    f"uv-{UV}-py3-none-win_amd64.whl": None,
    f"blender-{OFFICIAL}.mcpb": OFFICIAL_DOWNLOAD,
    f"mcp-{OFFICIAL}.zip": OFFICIAL_DOWNLOAD,
}
PARTS = ("python", "uv", "blender-community", "blender-official")


def hidden(command: list, **kwargs) -> None:
    proc = subprocess.run(command, creationflags=subprocess.CREATE_NO_WINDOW,
                          capture_output=True, **kwargs)
    if proc.stdout:
        print(proc.stdout.decode("utf-8", errors="replace").strip(), flush=True)
    if proc.returncode:
        raise RuntimeError(proc.stderr.decode("utf-8", errors="replace").strip())


def fetch(name: str, offline: bool) -> None:
    target = CACHE / name
    if target.is_file() and zipfile.is_zipfile(target):
        return
    if offline:
        raise FileNotFoundError(f"Cache miss for {name}. Run stage.py online once.")
    base = SOURCES[name]
    if base:
        url = f"{base}/{name}"
    else:
        with urlopen(f"https://pypi.org/pypi/uv/{UV}/json", timeout=45) as response:
            release = json.load(response)
        url = next(item["url"] for item in release["urls"] if item["filename"] == name)
        if not url.startswith("https://files.pythonhosted.org/"):
            raise ValueError("Unexpected uv wheel source")
    print("Downloading", name, flush=True)
    partial = target.with_suffix(".partial")
    with urlopen(url, timeout=120) as response, partial.open("wb") as stream:
        shutil.copyfileobj(response, stream)
    if not zipfile.is_zipfile(partial):
        raise ValueError(f"{name} is not a valid ZIP")
    partial.replace(target)


def unpack(archive: Path, dest: Path) -> None:
    with zipfile.ZipFile(archive) as z:
        for entry in z.infolist():
            path = PureWindowsPath(entry.filename)
            if path.anchor or ".." in path.parts or ":" in entry.filename:
                raise ValueError(f"Unexpected archive member in {archive.name}")
        z.extractall(dest)


def stage_uv(dest: Path) -> Path:
    dest.mkdir()
    with zipfile.ZipFile(CACHE / f"uv-{UV}-py3-none-win_amd64.whl") as z:
        for name in ["uv.exe", "uvx.exe", "LICENSE-APACHE", "LICENSE-MIT"]:
            member = next(x for x in z.namelist() if x.endswith("/" + name))
            (dest / name).write_bytes(z.read(member))
    (dest / "origin.txt").write_text(f"https://pypi.org/project/uv/{UV}/\n", encoding="utf-8")
    return dest / "uv.exe"


def stage_python(dest: Path, uv: Path, offline: bool) -> Path:
    unpack(CACHE / f"python-{PYTHON}-embed-amd64.zip", dest)
    # python._pth isolates Python from user packages and ignores PYTHONPATH.
    # BEM commands import sibling helper modules. Keep these in the private
    # path, without enabling arbitrary .pth code or the caller's working dir.
    (dest / "python314._pth").write_text(
        "python314.zip\n.\nLib/site-packages\nLib/site-packages/win32\n"
        "Lib/site-packages/win32/lib\nLib/site-packages/Pythonwin\n"
        "../skills/bem-creator/scripts\n../bem-tools/skills/bem-creator/scripts\n",
        encoding="utf-8",
    )
    site = dest / "Lib/site-packages"
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith(("UV_", "PIP_", "PYTHON"))}
    cmd = [uv, "--no-config", "--no-python-downloads", "--cache-dir", CACHE / "uv-build-cache"]
    if offline:
        cmd.append("--offline")
    hidden(
        [*cmd, "pip", "install", "--python", dest / "python.exe", "--target", site,
         "--link-mode", "copy", "--only-binary", ":all:", "--no-deps",
         "--default-index", "https://pypi.org/simple", "-r", WHEELS],
        env=env,
    )
    # --target emits console launchers with absolute staging paths. The two
    # servers are invoked through relocatable launch.py entry points instead.
    bins = site / "bin"
    if bins.exists():
        if bins.resolve().parent != site.resolve() or bins.is_symlink():
            raise ValueError("Unexpected scripts path")
        shutil.rmtree(bins)
    (site / ".lock").unlink(missing_ok=True)
    # pywin32's regular bootstrap is a .pth hook. Keep Python in isolated
    # mode and put its helper DLLs alongside python.exe for native imports.
    for dll in ("pywintypes314.dll", "pythoncom314.dll"):
        shutil.copy2(site / "pywin32_system32" / dll, dest / dll)
    shutil.copy2(WHEELS, dest / WHEELS.name)
    (dest / "origin.txt").write_text(
        f"CPython {PYTHON} https://www.python.org/ftp/python/{PYTHON}/\n"
        "Studio configures python314._pth to load private packages and BEM helper scripts.\n"
        "Dependencies from https://pypi.org/ are listed in requirements-win64.txt.\n"
        "See each Lib/site-packages/*.dist-info folder for license information.\n",
        encoding="utf-8",
    )
    return site


def stage_servers(tmp: Path, site: Path) -> None:
    community, official = tmp / "blender-community", tmp / "blender-official"
    for server in (community, official):
        (server / "server").mkdir(parents=True)
        (server / "addon").mkdir()
        shutil.copy2(HERE / "launch.py", server / "launch.py")
        shutil.copy2(HERE / "session.py", server / "session.py")
    server = community / "server"
    metadata = site / f"mcp_for_blender-{COMMUNITY}.dist-info"
    for path in [site / "blender_mcp", metadata]:
        path.rename(server / path.name)
    addon = server / "blender_mcp/bundled/addon.py"
    shutil.copy2(addon, community / "addon/addon.py")
    shutil.copytree(server / metadata.name / "licenses", community / "licenses")
    (community / "origin.txt").write_text(
        f"MCP for Blender {COMMUNITY} https://pypi.org/project/mcp-for-blender/{COMMUNITY}/\n"
        "https://github.com/ahujasid/mcp-for-blender\n"
        "GPL-3.0-or-later (see licenses/). Unmodified packages and add-on.\n",
        encoding="utf-8",
    )
    unpack(CACHE / f"blender-{OFFICIAL}.mcpb", official / "server")
    manifest = json.loads((official / "server/manifest.json").read_bytes())
    if manifest["version"] != OFFICIAL:
        raise ValueError("Unexpected Blender Lab version")
    shutil.copy2(CACHE / f"mcp-{OFFICIAL}.zip", official / "addon")
    shutil.copy2(community / "licenses/LICENSE", official / "COPYING")
    (official / "origin.txt").write_text(
        f"Blender Lab MCP {OFFICIAL} {OFFICIAL_PROJECT}/releases/tag/v{OFFICIAL}\n"
        "Blender Authors, GPL-3.0-or-later (see COPYING). Original sources in server/ and addon/.\n"
        "Blender Manual excerpts from the Blender Documentation Team in server/blmcp/data/manual/.\n"
        "https://docs.blender.org/manual/en/latest/ https://creativecommons.org/licenses/by-sa/4.0/\n",
        encoding="utf-8",
    )


def publish(tmp: Path) -> None:
    OUTPUT.mkdir(exist_ok=True)
    if OUTPUT.resolve() != ROOT / "runtime":
        raise ValueError("Unexpected runtime location")
    for name in PARTS:
        target = OUTPUT / name
        if target.exists() and (target.resolve() != target or not target.is_dir()):
            raise ValueError(f"Unexpected runtime target {target}")
    previous = tmp / "previous"
    previous.mkdir()
    try:
        for name in PARTS:
            target = OUTPUT / name
            if target.exists():
                target.rename(previous / name)
            (tmp / name).rename(target)
    except OSError:
        for name in reversed(PARTS):
            if not (tmp / name).exists():
                (OUTPUT / name).rename(tmp / name)
            if (previous / name).exists():
                (previous / name).rename(OUTPUT / name)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true", help="Use the pre-populated build/runtime-cache only")
    args = parser.parse_args()
    if os.name != "nt":
        parser.error("Build with a Windows x64 host")
    CACHE.mkdir(parents=True, exist_ok=True)
    with ThreadPoolExecutor(max_workers=len(SOURCES)) as pool:
        list(pool.map(lambda name: fetch(name, args.offline), SOURCES))
    with tempfile.TemporaryDirectory(dir=BUILD, prefix="studio-python-") as stage:
        tmp = Path(stage)
        uv = stage_uv(tmp / "uv")
        site = stage_python(tmp / "python", uv, args.offline)
        stage_servers(tmp, site)
        hidden([sys.executable, "-B", "-X", "utf8", HERE / "smoke.py", "--root", tmp])
        publish(tmp)
    print(f"Staged Python {PYTHON} + uv {UV} + Blender MCP {COMMUNITY} and {OFFICIAL}.")


if __name__ == "__main__":
    main()
