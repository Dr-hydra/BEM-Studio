"""Build debug or locally signed Android packages for ARM64 and x86_64."""

import argparse
import json
import os
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path

import android_runtime

ROOT = android_runtime.ROOT
GEN = ROOT / "src-tauri/gen/android"
SOURCE = ROOT / "android"
APP = GEN / "app"
MAIN = APP / "src/main"
TAURI = ["node", str(ROOT / "node_modules/@tauri-apps/cli/tauri.js")]


def run(*args):
    subprocess.run(args, check=True, cwd=ROOT)


def setup(be, target, headless=False):
    sdk = Path(
        os.getenv("ANDROID_HOME") or os.getenv("ANDROID_SDK_ROOT") or be / "toolchains/android/sdk"
    )
    if not sdk.is_dir():
        raise SystemExit("Set ANDROID_HOME to the installed Android SDK")
    os.environ["ANDROID_HOME"] = os.environ["ANDROID_SDK_ROOT"] = str(sdk.resolve())
    ndk = os.getenv("NDK_HOME") or os.getenv("ANDROID_NDK_HOME")
    if not ndk:
        ndk = max(
            (sdk / "ndk").iterdir(), key=lambda p: tuple(int(i) for i in p.name.split(".") if i.isdigit())
        )
    os.environ["NDK_HOME"] = os.environ["ANDROID_NDK_HOME"] = str(Path(ndk).resolve())
    os.environ.setdefault("CARGO_BUILD_JOBS", "6")
    os.environ.setdefault("CARGO_PROFILE_RELEASE_DEBUG", "0")
    os.environ.setdefault("CARGO_PROFILE_RELEASE_STRIP", "symbols")
    os.environ.setdefault("CARGO_PROFILE_DEV_DEBUG", "0")
    os.environ.setdefault("CARGO_PROFILE_DEV_STRIP", "symbols")
    os.environ.setdefault("CARGO_PROFILE_DEV_INCREMENTAL", "false")
    os.environ.setdefault(
        f"CARGO_TARGET_{target.arch.upper()}_LINUX_ANDROID_RUSTFLAGS",
        "-C link-arg=-Wl,-z,max-page-size=16384",
    )
    if not (APP / "build.gradle.kts").exists():
        run(*TAURI, "android", "init", "--ci", "--skip-targets-install")
    (GEN / "local.properties").write_text("sdk.dir=" + sdk.resolve().as_posix() + "\n", encoding="utf8")
    # Keep gen/ disposable. Version-controlled Kotlin and guest assets live outside
    # the directory cleaned by Tauri when it stages the application library.
    gradle = APP / "build.gradle.kts"
    content = gradle.read_text("utf8")
    if "// Studio Android" not in content:
        changes = """
    // Studio Android
    sourceSets["main"].java.srcDir(rootDir.resolve("../../../android/src"))
    packaging {
        jniLibs.useLegacyPackaging = true
        jniLibs.keepDebugSymbols.add("**/libstudio_*.so")
    }
    androidResources { noCompress += "zip" }
    """
        if "android {" not in content:
            raise RuntimeError("Tauri Gradle layout changed")
        content = content.replace("android {", "android {" + changes, 1)
    # Older generated projects put the ARM runtime in main. Use per-flavor
    # sources so that the two copies of studio.zip can never be mixed.
    content = re.sub(
        r'(?m)^ +sourceSets\["(?:main|arm64|x86_64)"\]\.(?:assets|jniLibs)\.srcDir\(rootDir\.resolve\("\.\./\.\./\.\./build/android/package[^\n]*\n',
        "",
        content,
    )
    marker = '    sourceSets["main"].java.srcDir(rootDir.resolve("../../../android/src"))'
    if marker not in content:
        raise RuntimeError("Tauri Android source layout changed")
    sources = [
        f'    sourceSets["{entry.flavor}"].{kind}.srcDir(rootDir.resolve("../../../{entry.output(headless).relative_to(ROOT).as_posix()}/{kind}"))'
        for entry in android_runtime.TARGETS.values()
        for kind in ("assets", "jniLibs")
    ]
    content = content.replace(marker, "\n".join([marker, *sources]), 1)
    # AGP 9.2 uses the classic release optimization property. Tauri 2.13
    # generates the newer gradual-R8 DSL. Keep release minification enabled.
    gradle.write_text(
        re.sub(
            r"optimization\s*\{\s*enable\s*=\s*true\s*\}",
            "isMinifyEnabled = true",
            content,
        ),
        encoding="utf8",
    )
    os.environ["VITE_STUDIO_ANDROID"] = "1"
    props = GEN / "gradle.properties"
    current = props.read_text("utf8")
    # Packaging both the native ELF and the compressed Blender data can
    # exhaust the template's 2 GiB Gradle heap. Only lift the stock default.
    if headless:
        updated = current.replace("org.gradle.jvmargs=-Xmx2048m ", "org.gradle.jvmargs=-Xmx4096m ")
        if updated != current:
            current = updated
            props.write_text(current, encoding="utf8")
    if "org.gradle.workers.max=" not in current:
        props.write_text(current + "\norg.gradle.workers.max=4\n", encoding="utf8")
    # The Tauri plugin in CARGO_HOME and this checkout can reside on different
    # Windows drives. Kotlin incremental path relativization then fails.
    if os.name == "nt" and "kotlin.incremental=" not in current:
        with props.open("a", encoding="utf8") as f:
            f.write("\nkotlin.incremental=false\n")
    for path in (GEN / "build.gradle.kts", GEN / "buildSrc/build.gradle.kts"):
        raw = path.read_text("utf8")
        path.write_text(
            re.sub(
                r"com.android.tools.build:gradle:\d+\.\d+\.\d+",
                "com.android.tools.build:gradle:9.2.1",
                raw,
            ),
            encoding="utf8",
        )
    wrapper = GEN / "gradle/wrapper/gradle-wrapper.properties"
    wrapper.write_text(
        re.sub(r"gradle-\d+(?:\.\d+)+-bin.zip", "gradle-9.8.0-bin.zip", wrapper.read_text("utf8")),
        encoding="utf8",
    )
    shutil.copyfile(SOURCE / "AndroidManifest.xml", MAIN / "AndroidManifest.xml")
    shutil.copyfile(SOURCE / "MainActivity.kt", MAIN / "java/studio/betterendfield/bem/MainActivity.kt")
    (MAIN / "res/drawable").mkdir(parents=True, exist_ok=True)
    shutil.copyfile(ROOT / "src-tauri/icons/128x128.png", MAIN / "res/drawable/studio_icon.png")
    (MAIN / "res/xml/file_paths.xml").write_text(
        '<paths><cache-path name="exchange" path="delivery/"/></paths>\n', encoding="utf8"
    )
    release_rules()


def release_rules():
    # Tauri discovers plugins by name. Jackson initializes its feature flags
    # through EnumSet, which calls values() by reflection on Android.
    rules = APP / "proguard-rules.pro"
    current = rules.read_text("utf8")
    for rule in (
        "-keep class studio.betterendfield.bem.StudioPlugin { *; }",
        "-keep enum com.fasterxml.jackson.** { *; }",
        "-keepattributes Signature,InnerClasses,EnclosingMethod,*Annotation*",
    ):
        if rule not in current:
            with rules.open("a", encoding="utf8") as f:
                f.write("\n" + rule + "\n")


def sign_release(apk, destination, credentials):
    keystore, alias, password, key_password = credentials
    build_tools = Path(os.environ["ANDROID_HOME"]) / "build-tools"
    signer = max(
        (p for p in build_tools.glob("*/lib/apksigner.jar") if re.fullmatch(r"\d+(\.\d+)+", p.parents[1].name)),
        key=lambda p: tuple(map(int, p.parents[1].name.split("."))),
    )
    java = Path(os.environ["JAVA_HOME"]) / "bin/java" if os.getenv("JAVA_HOME") else "java"
    tool = [java, "-jar", signer]
    # Never pass passwords on the command line or to Gradle/npm.
    with tempfile.TemporaryDirectory(dir=destination.parent) as folder:
        signed = Path(folder) / destination.name
        subprocess.run(
            [*tool, "sign", "--ks", keystore, "--ks-key-alias", alias, "--ks-pass", "env:STORE_PASS",
             "--key-pass", "env:KEY_PASS", "--v4-signing-enabled", "false", "--out", signed, apk],
            env={**os.environ, "STORE_PASS": password, "KEY_PASS": key_password},
            check=True,
        )
        run(*tool, "verify", signed)
        signed.replace(destination)


def main():
    args = argparse.ArgumentParser()
    args.add_argument("--abi", choices=android_runtime.TARGETS, default=android_runtime.DEFAULT_ABI)
    args.add_argument("--be", type=Path, default=ROOT.parent / "Better Endfield")
    args.add_argument("--offline", action="store_true")
    args.add_argument("--reuse-runtime", action="store_true")
    args.add_argument("--prepare-only", action="store_true")
    args.add_argument("--release", action="store_true", help="Build and sign with the Android release keystore")
    args.add_argument(
        "--headless", action="store_true", help="Include the on-device background Blender runtime"
    )
    opts = args.parse_args()
    password = os.environ.pop("BEM_STUDIO_ANDROID_STORE_PASS", "")
    key_password = os.environ.pop("BEM_STUDIO_ANDROID_KEY_PASS", "") or password
    keystore = os.environ.get("BEM_STUDIO_ANDROID_KEYSTORE", "")
    alias = os.environ.get("BEM_STUDIO_ANDROID_ALIAS", "bem-studio")
    if opts.release and not opts.prepare_only:
        if not password or not Path(keystore).is_file():
            raise SystemExit("Signing requires BEM_STUDIO_ANDROID_KEYSTORE and BEM_STUDIO_ANDROID_STORE_PASS")
        # Tauri and Cargo launch subprocesses from several directories.
        # Remap host paths even if a directory name contains spaces.
        flags = os.environ.get("CARGO_ENCODED_RUSTFLAGS", "").split("\x1f")
        if not any(flags):
            flags = os.environ.get("RUSTFLAGS", "").split()
        flags.extend(["-C", "link-arg=-Wl,-z,max-page-size=16384"])
        for base, label in [(Path.home(), "user"), (ROOT, "studio")]:
            flags.append(f"--remap-path-prefix={base}={label}")
        os.environ["CARGO_ENCODED_RUSTFLAGS"] = "\x1f".join(flags)
    target = android_runtime.TARGETS[opts.abi]
    setup(opts.be, target, opts.headless)
    package = target.output(opts.headless)
    if not opts.reuse_runtime:
        android_runtime.stage(opts.be, opts.offline, abi=target.abi, headless=opts.headless)
    if (
        not (package / "jniLibs" / target.abi / "libstudio_codex.so").is_file()
        or not (package / "assets/studio.zip").is_file()
        or (package / "jniLibs" / target.abi / "libstudio_blender.so").is_file() != opts.headless
    ):
        raise SystemExit(f"Prepare {target.abi} runtime first by omitting --reuse-runtime")
    if opts.prepare_only:
        return
    # Both editions share one Gradle variant. Updating the previous ZIP
    # in place can retain large gaps or fail when studio.zip changes size.
    # Repackage just this ABI, leaving compiled inputs and artifacts/ intact.
    mode = "release" if opts.release else "debug"
    output = APP / "build/outputs/apk" / target.flavor / mode
    suffix = "release-unsigned" if opts.release else "debug"
    apk = output / f"app-{target.flavor}-{suffix}.apk"
    apk.unlink(missing_ok=True)
    profile = [] if opts.release else ["--debug"]
    run(*TAURI, "android", "build", "--apk", "--target", target.arch, "--split-per-abi", *profile, "--ci")
    if not apk.is_file():
        raise SystemExit(f"Expected a newly assembled Android package at {apk}")
    with zipfile.ZipFile(apk) as archive:
        libs = {name for name in archive.namelist() if name.startswith("lib/")}
        if {n.split("/")[1] for n in libs} != {target.abi} or (
            f"lib/{target.abi}/libstudio_blender.so" in libs
        ) != opts.headless or "assets/studio.zip" not in archive.namelist():
            raise SystemExit("Incorrect ABI or Studio runtime in assembled APK")
    v = json.loads((ROOT / "package.json").read_bytes())["version"]
    variant = ("-blender" if opts.headless else "-lite") if opts.release else ("-blender-dev" if opts.headless else "-dev")
    dest = ROOT / f"artifacts/BEM-Studio-{v}-android-{target.flavor}{variant}.apk"
    dest.parent.mkdir(exist_ok=True)
    if opts.release:
        sign_release(apk, dest, (keystore, alias, password, key_password))
    else:
        shutil.copyfile(apk, dest)
    shutil.copyfile(SOURCE / "runtime/bem_studio.py", dest.parent / "bem_studio.py")
    print(dest)


if __name__ == "__main__":
    main()
