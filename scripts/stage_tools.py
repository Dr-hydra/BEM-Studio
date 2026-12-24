"""Prepare pinned desktop resources under runtime/; no credentials or game assets."""

import argparse
import json
import os
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path, PureWindowsPath

ROOT = Path(__file__).resolve().parents[1]
CONFIG = json.loads((ROOT / "config/skills.json").read_bytes())
BUILD = ROOT / "build"
OUTPUT = ROOT / "runtime"


def call(*args):
    return subprocess.check_output([str(a) for a in args], encoding="utf-8").strip()


def fetch_skills():
    checkout = BUILD / "blender-skills"
    if not checkout.is_dir():
        call(
            "git",
            "clone",
            "--filter=blob:none",
            "--sparse",
            "--no-checkout",
            CONFIG["upstream"] + ".git",
            checkout,
        )
        call("git", "-C", checkout, "sparse-checkout", "set", "skills")
        call("git", "-C", checkout, "checkout", "--detach", CONFIG["revision"])
    rev = call("git", "-C", checkout, "rev-parse", "HEAD")
    if rev != CONFIG["revision"] or call("git", "-C", checkout, "status", "--porcelain"):
        raise ValueError("Use a clean build/blender-skills checkout at " + CONFIG["revision"])
    return checkout


def verify_bundle(z):
    for member in z.infolist():
        parts = member.filename.replace("\\", "/").split("/")
        if ".." in parts or parts[0] != "BEM-Tools" or ":" in member.filename:
            raise ValueError("Unexpected BEM archive path")
        if parts[-1] in {".bem-cli.local", ".env", "auth.json"}:
            raise ValueError("Machine-local configuration in BEM archive")


def portable_catalog(catalog):
    """Remove workstation-specific prefixes from provenance fields in the staged copy."""
    refs = {"catalog_path", "evidence_file", "anchor_file"}
    changed = 0

    def visit(data):
        nonlocal changed
        if isinstance(data, list):
            for row in data:
                visit(row)
        elif isinstance(data, dict):
            for key, value in data.items():
                if key in refs and isinstance(value, str) and PureWindowsPath(value).is_absolute():
                    filename = PureWindowsPath(value).name
                    # Missing research inputs retain just their original source name.
                    if (catalog / "identities" / filename).is_file():
                        data[key] = "identities/" + filename
                    else:
                        data[key] = filename
                    changed += 1
                else:
                    visit(value)

    for path in catalog.rglob("*.json"):
        data = json.loads(path.read_bytes())
        before = changed
        visit(data)
        if before != changed:
            path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("Portable catalog references:", changed)


def assemble(args, tmp):
    source = fetch_skills()
    licenses = tmp / "notices"
    licenses.mkdir()
    shutil.copyfile(ROOT / "LICENSE", licenses / "Studio-AGPL-3.0.txt")
    shutil.copyfile(source / "LICENSE", licenses / "Blender-Skills-MIT.txt")
    for p in (ROOT / "src/ui/fonts").glob("*.txt"):
        shutil.copyfile(p, licenses / p.name)
    licenses.joinpath("origins.txt").write_text(
        "BEM Studio " + args.version + " (AGPL-3.0-only)\n"
        "Blender Skills " + CONFIG["upstream"] + "/tree/" + CONFIG["revision"] + "\n"
        "BEM Tools & bem-creator https://github.com/Dr-hydra/Better-Endfield (AGPL-3.0-only)\n"
        "OpenAI Codex https://github.com/openai/codex (Apache-2.0)\n",
        encoding="utf-8",
    )
    with zipfile.ZipFile(args.bem) as z:
        verify_bundle(z)
        z.extractall(tmp)
    bem = tmp / "bem-tools"
    (tmp / "BEM-Tools").rename(bem)
    for file in ["BetterEndfieldNext.BemConverter.exe", "LICENSE.txt", "catalog/coverage.json"]:
        if not (bem / file).is_file():
            raise FileNotFoundError(bem / file)
    portable_catalog(bem / "catalog")
    skills = tmp / "skills"
    for name in CONFIG["skills"]:
        if name == "bem-creator":
            original = bem / "skills" / name
        elif name == "bem-catalog":
            original = ROOT / "skills" / name
        else:
            original = source / "skills" / name
        entry = (original / "SKILL.md").read_text(encoding="utf-8-sig")
        if not re.search("^name: *" + re.escape(name) + r"\s*$", entry, re.MULTILINE):
            raise ValueError("Wrong skill name for " + name)
        shutil.copytree(
            original,
            skills / name,
            ignore=shutil.ignore_patterns(".git", "__pycache__", "*.pyc", ".bem-cli.local"),
        )
    shutil.copyfile(source / "LICENSE", skills / "LICENSE.blender-skills")
    codex = Path(args.codex)
    for item in [
        "bin/codex.exe",
        "codex-path/rg.exe",
        "codex-resources/codex-command-runner.exe",
        "codex-resources/codex-windows-sandbox-setup.exe",
    ]:
        if not (codex / item).is_file():
            raise FileNotFoundError(codex / item)
    v = call(codex / "bin/codex.exe", "--version")
    if v != "codex-cli 0.171.0" and not args.allow_local_codex:
        raise ValueError(f"Codex version {v} not tested; use @openai/codex@0.171.0")
    shutil.copytree(codex, tmp / "codex")
    license_file = next(
        (
            p
            for p in [codex.parent.parent / "LICENSE", args.license, BUILD / "codex-LICENSE"]
            if p and p.is_file()
        ),
        None,
    )
    if not license_file:
        import urllib.request

        with urllib.request.urlopen(
            "https://raw.githubusercontent.com/openai/codex/rust-v0.171.0/LICENSE", timeout=30
        ) as res:
            body = res.read()
        if b"Apache License" not in body:
            raise ValueError("Missing Codex license")
        license_file = BUILD / "codex-LICENSE"
        license_file.write_bytes(body)
    shutil.copy2(license_file, licenses / "Codex-Apache.txt")
    (tmp / "codex" / "version.txt").write_text(v + "\n", encoding="utf-8")
    print(
        v,
        "BEM",
        call(bem / "BetterEndfieldNext.BemConverter.exe", "--version"),
        "Skills",
        len(CONFIG["skills"]),
    )


def main():
    package = (
        Path(os.environ["APPDATA"]) / "npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64"
    )
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--bem",
        type=Path,
        default=ROOT.parent / "Better Endfield/artifacts/bem-creator-skill/BEM-Tools-dev-win-x64.zip",
    )
    parser.add_argument("--codex", type=Path, default=package / "vendor/x86_64-pc-windows-msvc")
    parser.add_argument("--allow-local-codex", action="store_true")
    parser.add_argument("--license", type=Path)
    args = parser.parse_args()
    args.version = json.loads((ROOT / "package.json").read_bytes())["version"]
    BUILD.mkdir(exist_ok=True)
    OUTPUT.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=BUILD) as staging:
        tmp = Path(staging)
        assemble(args, tmp)
        for name in ("skills", "notices", "codex", "bem-tools"):
            dest = OUTPUT / name
            if dest.exists():
                if dest.resolve().parent != OUTPUT.resolve() or dest.is_symlink():
                    raise ValueError("Unexpected output " + str(dest))
                dest.rename(tmp / ("old-" + name))
            (tmp / name).rename(dest)


if __name__ == "__main__":
    main()
