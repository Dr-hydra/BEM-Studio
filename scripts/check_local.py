"""Read back locally generated Studio packages and run the isolated, windowless smoke checks."""

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

from package_local import BUILD, OUT, ROOT, STEM, resources


def check_cli(root, base):
    bem = root / "bem-tools"
    cli = bem / "BetterEndfieldNext.BemConverter.exe"
    engine = root / "codex/bin/codex.exe"
    python = root / "python/python.exe"
    project = base / "创作测试 A"
    shutil.copytree(bem / "examples/multi-resource/project", project)
    env = {
        k: v
        for k, v in os.environ.items()
        if k.upper()
        in {
            "WINDIR",
            "SYSTEMROOT",
            "SYSTEMDRIVE",
            "PATHEXT",
            "PROGRAMFILES",
            "PROGRAMFILES(X86)",
            "PROGRAMDATA",
            "USERNAME",
            "USERDOMAIN",
            "COMSPEC",
            "PATH",
        }
    }
    env.update(
        BEM_CLI=str(cli),
        TEMP=str(base),
        TMP=str(base),
        HOME=str(base),
        USERPROFILE=str(base),
        APPDATA=str(base),
        LOCALAPPDATA=str(base),
        CODEX_HOME=str(base / "home"),
    )

    def call(*args):
        out = subprocess.run(
            list(map(str, args)),
            cwd=project,
            check=False,
            env=env,
            capture_output=True,
            creationflags=subprocess.CREATE_NO_WINDOW,
            timeout=120,
        )
        if out.returncode:
            raise RuntimeError((out.stderr + out.stdout).decode("utf-8", errors="replace")[-1200:])
        return out.stdout.decode("utf-8-sig", errors="replace").strip()

    print(call(engine, "--version"))
    print(call(cli, "--version"))
    call(cli, "build", "export.bemproj.json")
    package = project / "dist/synthetic.bem"
    call(
        cli,
        "validate",
        package,
        "--resource",
        "weapon",
        "--platform",
        "android-arm64",
        "--report",
        "weapon.json",
    )
    if not package.is_file() or not (project / "weapon.json").is_file():
        raise RuntimeError("Missing synthetic output")
    skill = root / "skills/bem-creator/scripts/bem_project.py"
    health = call(python, "-B", "-X", "utf8", skill, "doctor")
    if "BetterEndfieldNext.BemConverter.exe" not in health:
        raise RuntimeError("Packaged converter was not discovered")
    audit = call(python, "-B", "-X", "utf8", skill, "audit", package)
    if not json.loads(audit):
        raise RuntimeError("Packaged BEM skill audit returned no data")
    print("BEM build / validate / Skill audit OK")
    print(
        call(
            sys.executable,
            "-B",
            "-X",
            "utf8",
            ROOT / "scripts/runtime/smoke.py",
            "--root",
            root,
            "--codex",
            engine,
        )
    )


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--only", choices=["setup", "portable"])
    args = ap.parse_args()
    files = list(resources())
    with tempfile.TemporaryDirectory(prefix="发布检查 ", dir=BUILD) as tmp:
        base = Path(tmp)
        if args.only != "setup":
            dest = base / "解压目录"
            with zipfile.ZipFile(OUT / f"{STEM}-portable.zip") as z:
                for item in z.infolist():
                    p = Path(item.filename)
                    if p.is_absolute() or ".." in p.parts or p.drive or p.parts[0] != "BEM Studio":
                        raise ValueError("Archive contains unexpected path")
                z.extractall(dest)
            root = dest / "BEM Studio"
            if not (root / "BEM Studio.exe").is_file():
                raise ValueError("Portable EXE missing")
            for src in files:
                if (root / src.relative_to(ROOT)).stat().st_size != src.stat().st_size:
                    raise ValueError("Portable resource differs " + src.name)
            print("Portable runtime records:", len(files))
            check_cli(root / "runtime", base)
        if args.only != "portable":
            binary = OUT / f"{STEM}-setup.exe"
            z = ROOT / "runtime/bem-tools/7zip/7z.exe"
            out = subprocess.check_output(
                [str(z), "l", "-sccUTF-8", "-slt", str(binary)], creationflags=subprocess.CREATE_NO_WINDOW
            )
            names = {
                x[7:].strip().replace("\\", "/")
                for x in out.decode("utf-8").splitlines()
                if x.startswith("Path = ")
            }
            missing = [str(f) for f in files if f.relative_to(ROOT).as_posix() not in names]
            if "bem-studio.exe" not in names or missing:
                raise ValueError(f"Installer missing {len(missing)} entries: {missing[:3]}")
            subprocess.run(
                [str(z), "t", "-bso0", str(binary)], check=True, creationflags=subprocess.CREATE_NO_WINDOW
            )
            print("NSIS integrity and runtime records:", len(files))


if __name__ == "__main__":
    main()
