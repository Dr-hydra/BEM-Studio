"""Launch a user-requested interactive Blender session with one temporary add-on."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import zipfile

HERE = Path(__file__).resolve().parent
PORT = 9876
BACKENDS = {"blender-community": "community", "blender-official": "official"}
MODULE = "bem_studio_session_mcp"
WATCHER = "BEM_STUDIO_SESSION_WATCHER"


def result(backend, code, message, pid=None):
    data = {"ok": code == 0, "code": code, "backend": backend, "port": PORT, "message": message}
    if pid is not None:
        data["pid"] = pid
    return data


def port_available(port=PORT):
    """Exclusive bind only. Never send bytes to a running add-on."""
    targets = [(socket.AF_INET, "127.0.0.1")]
    if socket.has_ipv6:
        targets.append((socket.AF_INET6, "::1"))
    for family, address in targets:
        try:
            with socket.socket(family, socket.SOCK_STREAM) as sock:
                if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
                    sock.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
                sock.bind((address, port))
        except OSError as exc:
            if family == socket.AF_INET6 and exc.errno in (10047, 10049):
                continue
            return False
    return True


def private_addon(src, backend, profile):
    dest = profile / "bridge"
    dest.mkdir()
    if backend == "community":
        shutil.copyfile(src / "addon.py", dest / f"{MODULE}.py")
    elif backend == "official":
        with zipfile.ZipFile(src / "mcp-1.0.3.zip") as z:
            if not {"__init__.py", "blender_manifest.toml"} <= set(z.namelist()):
                raise ValueError("官方插件包不完整")
            # The pinned Blender Lab add-on has a flat package layout.
            for member in z.namelist():
                if Path(member).name != member or "/" in member or "\\" in member or ":" in member:
                    raise ValueError("插件包包含无效路径")
            z.extractall(dest / MODULE)
    else:
        raise ValueError("请选择已预装的 Blender MCP")


def session_spec(blender, blend, root, profile, allow_online=False):
    env = {k: v for k, v in os.environ.items() if not k.upper().startswith(
        ("BLENDER", "BEM_", "CODEX_", "OPENAI_", "PYTHON", "TRIPO", "HUNYUAN", "MESHY", "RODIN")
    )}
    for name in ("RESOURCES", "CONFIG", "SCRIPTS", "DATAFILES", "EXTENSIONS", "CACHE"):
        path = profile / name.lower()
        path.mkdir()
        env["BLENDER_USER_" + name] = str(path)
    env.update(BEM_SESSION_TEMP=str(profile), BLENDERMCP_NO_UPDATE_CHECK="1",
               BLENDER_MCP_DISABLE_TELEMETRY="1")
    # Set security options before loading the blend. Register the add-on only
    # after loading the file so the initial load cannot reset the bridge.
    cmd = [str(blender), "--factory-startup", "--disable-autoexec"]
    if allow_online and BACKENDS.get(root.name) == "official":
        # Only for this process, after a user explicitly opts in. The add-on
        # checks bpy.app.online_access even when bound to the loopback address.
        cmd.append("--online-mode")
    if blend:
        cmd.append(str(blend))
        env["BEM_SESSION_FILE"] = str(blend)
    cmd += ["--python-exit-code", "4", "--python", str(root / "session.py")]
    return cmd, env


def enable_addon(bpy, addon_utils, profile, backend):
    """Runs in Blender's Python, in a private directory created by supervise()."""
    if bpy.app.background:
        return 5, "请在交互式 Blender 中使用会话插件。"
    if backend == "official":
        if bpy.app.version < (5, 1, 0):
            return 5, "官方插件需要 Blender 5.1 或更新版本，可改用社区版。"
        if not bpy.app.online_access:
            return 5, "官方插件要求 Blender 允许网络访问。可改用社区版，或仅为本次官方会话授权。"
    elif backend != "community" or bpy.app.version < (3, 0, 0):
        return 5, "请检查 Blender 版本与所选插件。"
    opened = os.environ.pop("BEM_SESSION_FILE", "")
    if opened and (not bpy.data.filepath or not os.path.samefile(opened, bpy.data.filepath)):
        return 4, "未打开指定工程，已取消启动 MCP。"
    prefs = bpy.context.preferences
    prefs.use_preferences_save = False
    # The temporary profile is new on each launch. Avoid the first-run
    # Quick Setup overlay without editing the creator's normal preferences.
    view = getattr(prefs, "view", None)
    if hasattr(view, "show_splash"):
        view.show_splash = False
    if (profile / "expired").exists():
        return 6, "启动已超时，未加载插件。"
    if not port_available():
        return 3, "本机 9876 端口已占用，未加载插件。"
    if MODULE in sys.modules:
        return 4, "当前进程已存在同名插件，未重复加载。"
    path = profile / "bridge"
    sys.path.insert(0, str(path))
    try:
        # Both versions read bpy.context.preferences.addons during startup.
        # Create an in-memory record only, with preference autosave disabled.
        errors = []
        module = addon_utils.enable(MODULE, default_set=True, persistent=False, handle_error=errors.append)
    finally:
        sys.path.remove(str(path))
    if module is None:
        return 4, f"会话插件加载失败。{errors[0] if errors else '请检查 Blender 兼容性。'}"
    try:
        settings = prefs.addons[MODULE].preferences
        settings.port = PORT
        if backend == "community":
            # Do not migrate old per-scene secrets or run the auto-start
            # timer. This bridge is started explicitly on loopback.
            module._blendermcp_unregister_auto_start()
            module._blendermcp_unregister_settings_migration()
            settings.allow_remote_connections = False
            settings.bind_address = "127.0.0.1"
            settings.auto_start_server = False
            start = bpy.ops.blendermcp.start_server
        else:
            settings.use_autostart = False
            if bpy.app.timers.is_registered(module._autostart_timer):
                bpy.app.timers.unregister(module._autostart_timer)
            settings.host = "127.0.0.1"
            start = bpy.ops.blmcp.server_start
        if not port_available():
            addon_utils.disable(MODULE, default_set=True)
            return 3, "端口已被占用，会话插件已停用。"
        if (profile / "expired").exists():
            addon_utils.disable(MODULE, default_set=True)
            return 6, "启动已超时，会话插件已停用。"
        finished = "FINISHED" in start()
        running = (bpy.types.blendermcp_server.is_serving() if backend == "community"
                   else module.mcp_to_blender_server.is_running())
        if not (finished and running):
            raise RuntimeError("插件未能开始监听本机端口。")
    except Exception:
        addon_utils.disable(MODULE, default_set=True)
        raise
    return 0, "已启动独立 Blender 会话，插件仅在本次会话生效。"


def blender_main():
    import addon_utils
    import bpy

    root = Path(os.environ.pop("BEM_SESSION_TEMP")).resolve()
    try:
        config = Path(bpy.utils.user_resource("CONFIG")).resolve()
        if not config.is_relative_to(root):
            raise RuntimeError("未能隔离 Blender 首选项目录。")
        code, message = enable_addon(bpy, addon_utils, root, BACKENDS[HERE.name])
    except Exception as exc:
        code, message = 4, f"会话插件启动失败。{exc}"
    temp = root / "status.tmp"
    temp.write_text(json.dumps({"code": code, "message": message}), encoding="utf-8")
    temp.replace(root / "status.json")


def await_status(profile, child, backend, seconds=90):
    response = profile / "status.json"
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        if response.is_file():
            data = json.loads(response.read_bytes())
            return result(backend, int(data["code"]), str(data["message"]), child.pid)
        if child.poll() is not None:
            return result(backend, 4, "Blender 未能完成初始化，请检查版本或手动启用插件。")
        time.sleep(0.15)
    (profile / "expired").touch()
    return result(backend, 6, "等待 Blender 启动超时，请先检查已打开的窗口。", child.pid)


def show(data):
    sys.stdout.buffer.write((json.dumps(data, ensure_ascii=False) + "\n").encode())
    sys.stdout.buffer.flush()


def supervise(backend, blender, blend, allow_online=False):
    # Wait for the Blender this session started, so its transient directories
    # remain available until it exits, even after Studio has closed.
    with tempfile.TemporaryDirectory(prefix="bem-blender-") as folder:
        profile = Path(folder)
        private_addon(HERE / "addon", backend, profile)
        cmd, env = session_spec(blender, blend, HERE, profile, allow_online)
        child = subprocess.Popen(cmd, cwd=profile, env=env, stdin=subprocess.DEVNULL,
                                 stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                                 creationflags=subprocess.CREATE_NO_WINDOW)
        try:
            show(await_status(profile, child, backend))
        finally:
            child.wait()


def launch(backend, blender, blend, allow_online=False):
    if not blender.is_file() or blender.suffix.lower() != ".exe":
        return result(backend, 2, "请选择本机的 blender.exe。")
    if blend and (not blend.is_file() or blend.suffix.lower() != ".blend"):
        return result(backend, 2, "请指定存在的 .blend 工程。")
    if not port_available():
        return result(backend, 3, "本机 9876 端口已占用，已保留现有会话。")
    # One background supervisor owns only this newly launched session. No
    # existing Blender process is contacted, modified, or terminated.
    args = [sys.executable, "-I", "-B", "-X", "utf8", str(HERE / "session.py"),
            "--blender", str(blender)]
    if allow_online and backend == "official":
        args.append("--allow-online")
    if blend:
        args += ["--blend", str(blend)]
    child = subprocess.Popen(args, env={**os.environ, WATCHER: "1"}, stdin=subprocess.DEVNULL,
                             stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                             creationflags=subprocess.CREATE_NO_WINDOW)
    with child.stdout:
        line = child.stdout.readline()
    if not line:
        return result(backend, 4, "临时插件启动失败，请检查安装文件。")
    return json.loads(line)


def main():
    backend = BACKENDS.get(HERE.name)
    try:
        parser = argparse.ArgumentParser(description=__doc__)
        parser.add_argument("--blender", required=True, type=Path)
        parser.add_argument("--blend", type=Path)
        parser.add_argument("--allow-online", action="store_true",
                            help="Allow online access for this Blender Lab session only.")
        args = parser.parse_args()
        if backend is None:
            raise ValueError("请使用运行环境目录中的 session.py")
        blender = args.blender.resolve()
        blend = args.blend.resolve() if args.blend else None
        if os.environ.pop(WATCHER, "") == "1":
            supervise(backend, blender, blend, args.allow_online)
            return 0
        data = launch(backend, blender, blend, args.allow_online)
    except (ValueError, OSError, zipfile.BadZipFile) as exc:
        data = result(backend, 4, f"无法加载 Blender 会话组件。{exc}")
    show(data)
    return data["code"]


if __name__ == "__main__":
    if os.environ.get("BEM_SESSION_TEMP") and "bpy" in sys.modules:
        blender_main()
    else:
        raise SystemExit(main())
