"""Pinned Alpine Blender 5.1 ARM64 and x86-64 runtime for optional Studio APKs."""

import json
from pathlib import Path

SYSTEM = "/usr/share/blender/5.1"


def urls(arch):
    result = []
    for row in Path(__file__).with_name("android_blender.lock").read_text("utf8").splitlines():
        if not row or row.startswith("#"):
            continue
        repo, package, *arches = row.split()
        if not arches or arch in arches:
            result.append(f"https://dl-cdn.alpinelinux.org/alpine/v3.24/{repo}/{arch}/{package}.apk")
    return result


def include(name):
    if name == "usr/bin/blender-headless":
        return True
    if name.startswith("usr/share/blender/5.1/"):
        return not name.startswith(
            (
                "usr/share/blender/5.1/datafiles/locale/",
                "usr/share/blender/5.1/datafiles/studiolights/",
                "usr/share/blender/5.1/scripts/templates_",
            )
        )
    if name.startswith("usr/lib/python3.14/site-packages/"):
        return "/tests/" not in name and not name.endswith((".a", ".h", ".pyi", ".pyc"))
    if name.startswith(("lib/", "usr/lib/")):
        return ".so" in name
    return name.startswith("usr/share/licenses/")


def finish(bundle):
    for name in ("usr/bin/blender-headless", "usr/lib/libOpenImageDenoise.so.2"):
        if name not in bundle.links:
            raise ValueError(f"Missing Blender runtime component: {name}")
    for name in (
        "usr/share/blender/5.1/scripts/modules/bpy/__init__.py",
        "usr/share/blender/5.1/datafiles/colormanagement/config.ocio",
        "usr/lib/python3.14/site-packages/numpy/__init__.py",
    ):
        if "linux/" + name not in bundle.files:
            raise ValueError(f"Missing Blender resource: {name}")
    bundle.links["usr/bin/blender"] = "/usr/bin/blender-headless"
    info = {
        "version": "5.1.2",
        "arch": bundle.target.arch,
        "executable": "/usr/bin/blender-headless",
        "resources": SYSTEM,
    }
    bundle.add("blender-headless.json", json.dumps(info))
    bundle.add(
        "licenses/Blender.txt",
        "Blender 5.1.2 (GPL-3.0-or-later)\nhttps://www.blender.org/about/license/\n"
        "https://download.blender.org/source/blender-5.1.2.tar.xz\n"
        "https://gitlab.alpinelinux.org/alpine/aports/-/tree/3.24-stable/community/blender\n",
    )
