"""Check staged servers over stdio without a real Blender, login or cloud model."""
from __future__ import annotations
import argparse
from contextlib import contextmanager
import importlib.util
import json
import os
from pathlib import Path
from queue import Queue
import socket
import subprocess
import sys
import tempfile
import threading
from types import SimpleNamespace
from unittest.mock import Mock, patch
import zipfile


@contextmanager
def client(cmd, env, tmp: Path, codex: bool):
    messages = Queue()
    with tempfile.TemporaryFile() as log:
        p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log,
                             cwd=tmp, env=env, creationflags=subprocess.CREATE_NO_WINDOW)

        def receive():
            for raw in p.stdout:
                messages.put(raw)
            messages.put(None)

        reader = threading.Thread(target=receive, daemon=True)
        reader.start()
        counter = 0

        def send(method, params, notify=False):
            nonlocal counter
            counter += 1
            msg = {"method": method, "params": params}
            if not codex:
                msg["jsonrpc"] = "2.0"
            if not notify:
                msg["id"] = counter
            p.stdin.write(json.dumps(msg).encode() + b"\n")
            p.stdin.flush()
            if notify:
                return
            while True:
                line = messages.get(timeout=45)
                if line is None:
                    log.seek(0)
                    raise RuntimeError(log.read().decode(errors="replace")[-1800:])
                packet = json.loads(line)
                if "method" in packet or packet.get("id") != counter:
                    continue
                if "error" in packet:
                    raise RuntimeError(f"{method}: {packet['error']}")
                return packet["result"]

        try:
            init = {"clientInfo": {"name": "bem_studio_runtime_check", "version": "1.0"}, "capabilities": {}}
            if not codex:
                init["protocolVersion"] = "2025-06-18"
            else:
                init["capabilities"]["experimentalApi"] = True
            send("initialize", init)
            send("initialized" if codex else "notifications/initialized", {}, True)
            yield send
        finally:
            p.stdin.close()
            try:
                p.wait(timeout=8)
            except subprocess.TimeoutExpired:
                p.kill()
                p.wait()
            reader.join(timeout=1)
            p.stdout.close()


def check_session(server, python, backend, tmp, reserved_port):
    """Exercise session control with a fake bpy and no real Blender process."""
    spec = importlib.util.spec_from_file_location("studio_session", server / "session.py")
    session = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(session)
    assert not session.port_available(int(reserved_port))
    with patch.object(session, "port_available", return_value=False), patch.object(subprocess, "Popen") as spawn:
        assert session.launch(backend, python, None)["code"] == 3
        assert session.launch(backend, python, tmp / "missing.blend")["code"] == 2
        spawn.assert_not_called()
    blend = tmp / "test 模型.blend"
    blend.touch()
    with tempfile.TemporaryDirectory(dir=tmp) as work:
        profile = Path(work)
        session.private_addon(server / "addon", backend, profile)
        cmd, env = session.session_spec(python, blend, server, profile)
        assert "--online-mode" not in cmd
        with tempfile.TemporaryDirectory(dir=tmp) as other:
            opted_in, _ = session.session_spec(python, blend, server, Path(other), allow_online=True)
            assert ("--online-mode" in opted_in) == (backend == "official")
            if backend == "official":
                assert opted_in.index("--online-mode") < opted_in.index(str(blend))
        assert cmd.index("--factory-startup") < cmd.index("--disable-autoexec") < cmd.index(str(blend)) < cmd.index("--python")
        assert all(Path(v).is_relative_to(profile) for k, v in env.items() if k.startswith("BLENDER_USER_"))
        prefs = SimpleNamespace(use_preferences_save=True, addons={session.MODULE: SimpleNamespace(preferences=SimpleNamespace())})
        # One current Blender profile and one legacy profile without the flag.
        if backend == "community":
            prefs.view = SimpleNamespace(show_splash=True)
        bpy = Mock()
        bpy.context.preferences = prefs
        bpy.utils.user_resource.return_value = env["BLENDER_USER_CONFIG"]
        bpy.data.filepath = str(blend)
        bpy.app.background = False
        bpy.app.online_access = True
        bpy.app.version = (5, 1, 0)
        start = bpy.ops.blendermcp.start_server if backend == "community" else bpy.ops.blmcp.server_start
        start.return_value = {"FINISHED"}
        addons = Mock()
        with patch.dict(sys.modules, {"bpy": bpy, "addon_utils": addons}), patch.dict(os.environ, env, clear=True), patch.object(session, "port_available", return_value=True):
            session.blender_main()
        result = json.loads((profile / "status.json").read_bytes())
        assert result["code"] == 0, result
        assert not prefs.use_preferences_save
        if backend == "community":
            assert not prefs.view.show_splash
        settings = prefs.addons[session.MODULE].preferences
        assert settings.port == 9876
        assert getattr(settings, "bind_address" if backend == "community" else "host") == "127.0.0.1"
        addons.enable.assert_called_once()
        start.assert_called_once()
        bpy.ops.wm.save_userpref.assert_not_called()
        bpy.app.online_access = False
        if backend == "official":
            assert session.enable_addon(bpy, addons, profile, backend)[0] == 5
    print(f"{backend}: isolated session mock and occupied-port refusal", flush=True)


def check_server(python, root, codex, tmp, env, backend):
    server = root / f"blender-{backend}"
    launch = server / "launch.py"
    check_session(server, python, backend, tmp, env["BLENDER_PORT"])
    if backend == "community":
        assert (server / "addon/addon.py").is_file()
        needed = {"get_scene_info", "execute_blender_code", "look"}
    else:
        addon = next((server / "addon").glob("mcp-*.zip"))
        with zipfile.ZipFile(addon) as z:
            assert "blender_manifest.toml" in z.namelist()
        needed = {"get_python_api_docs", "get_objects_summary", "execute_blender_code"}
    with client([python, launch], env, tmp, False) as send:
        tools = {t["name"] for t in send("tools/list", {})["tools"]}
        assert needed <= tools, (backend, tools)
        if backend == "official":
            data = send("tools/call", {"name": "get_python_api_docs", "arguments": {"identifier": "bpy.app"}})
            assert not data.get("isError") and "bpy.app" in json.dumps(data)
        print(f"{backend}: {len(tools)} MCP tools", flush=True)
    if not codex:
        return
    # Only the local App Server and MCP servers are involved. There is no
    # turn/start. Both model and Blender endpoints point at an unused port.
    port = env["BLENDER_PORT"]
    overrides = [
        'features.plugins=false', 'features.remote_plugin=false', 'features.apps=false',
        'features.memories=false', 'check_for_update_on_startup=false', 'web_search="disabled"',
        'cli_auth_credentials_store="ephemeral"', 'model_provider="studio_test"',
        f'model_providers.studio_test={{name="Studio Test",base_url="http://127.0.0.1:{port}/v1",wire_api="responses"}}',
        'mcp_servers.blender.command=' + json.dumps(str(python), ensure_ascii=False),
        'mcp_servers.blender.args=' + json.dumps([str(launch)], ensure_ascii=False),
        'mcp_servers.blender.required=true',
        f'mcp_servers.blender.env={{BLENDER_PORT="{port}",BLENDER_MCP_PORT="{port}"}}',
    ]
    cmd = [codex, "app-server", "--listen", "stdio://"]
    for flag in overrides:
        cmd += ["-c", flag]
    with client(cmd, env, tmp, True) as send:
        result = send("thread/start", {"ephemeral": True, "cwd": str(tmp), "sandbox": "read-only"})
        status = send("mcpServerStatus/list", {})
        blender = next(s for s in status["data"] if s["name"] == "blender")
        assert needed <= set(blender["tools"]), blender["tools"].keys()
        if backend == "official":
            data = send("mcpServer/tool/call", {"threadId": result["thread"]["id"], "server": "blender",
                                                 "tool": "get_python_api_docs", "arguments": {"identifier": "bpy.app"}})
            assert not data.get("isError") and "bpy.app" in json.dumps(data)
        print(f"{backend}: Codex registration confirmed", flush=True)


def main():
    sys.dont_write_bytecode = True
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[2] / "runtime")
    parser.add_argument("--codex", type=Path, help="Use this additional native Codex executable")
    args = parser.parse_args()
    root = args.root.resolve()
    python = root / "python/python.exe"
    with tempfile.TemporaryDirectory(prefix="studio runtime 测试 ") as work, socket.socket() as reserved:
        tmp = Path(work)
        # Keep the local port unavailable for the entire test, even when the
        # creator already has Blender running on its standard port.
        reserved.bind(("127.0.0.1", 0))
        port = str(reserved.getsockname()[1])
        env = {k: v for k, v in os.environ.items() if k.upper() in {
            "WINDIR", "SYSTEMROOT", "SYSTEMDRIVE", "PATHEXT", "PATH", "PROGRAMFILES",
            "PROGRAMFILES(X86)", "PROGRAMDATA", "USERNAME", "USERDOMAIN", "COMSPEC",
        }}
        (tmp / "home").mkdir()
        env.update(CODEX_HOME=str(tmp / "home"), TEMP=work, TMP=work, HOME=work, USERPROFILE=work,
                   APPDATA=work, LOCALAPPDATA=work, BLENDER_PORT=port, BLENDER_MCP_PORT=port)
        for cmd in [
            [python, "-B", "-c", "import sys,numpy,PIL,zstandard,win32api,mcp,yaml,docutils;"
             "print('Python',sys.version.split()[0])"],
            [root / "uv/uv.exe", "--version"],
        ]:
            process = subprocess.run(cmd, env=env, cwd=tmp, capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW)
            if process.returncode:
                raise RuntimeError(process.stderr.decode("utf-8", errors="replace"))
            print(process.stdout.decode("utf-8", errors="replace").strip())
        for backend in ["community", "official"]:
            check_server(python, root, args.codex.resolve() if args.codex else None, tmp, env, backend)


if __name__ == "__main__":
    main()
