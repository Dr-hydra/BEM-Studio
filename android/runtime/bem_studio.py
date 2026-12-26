# SPDX-License-Identifier: AGPL-3.0-only
"""Install this single file in Android Blender. No pip, external network or startup listeners."""

bl_info = {
    "name": "BEM Studio · 手机连接",
    "author": "Better Endfield",
    "version": (0, 2, 0),
    "blender": (4, 0, 0),
    "location": "3D View > Sidebar > BEM Studio",
    "category": "Interface",
}

import base64
import contextlib
import io
import itertools
import json
import os
import re
import secrets
import select
import socket
import struct
import tempfile
import threading
import time
import traceback
import zlib
from concurrent.futures import CancelledError, Future
from concurrent.futures import TimeoutError as WaitExpired
from pathlib import Path

import bpy

_state = None
_CHUNK = 384 * 1024
_FILES = {"begin_put", "put", "end_put", "cancel_put", "read_chunk"}
_SCENE = {"get_scene_info", "get_object_info", "get_viewport_screenshot", "execute_code"}


def exchange(state, project):
    if not isinstance(project, str) or not re.fullmatch(r"[a-fA-F0-9-]{1,64}", project):
        raise ValueError("需要有效的工程 ID")
    root = state["root"]
    if not root:
        raise OSError("无法创建 Blender 交换目录")
    dest = root / project
    dest.mkdir(parents=True, exist_ok=True)
    dest.resolve().relative_to(root)
    return dest.resolve()


def checked(root, filename):
    rel = Path(filename)
    if not rel.parts or rel.is_absolute() or ".." in rel.parts:
        raise ValueError("需要工程内相对路径")
    target = (root / rel).resolve()
    target.relative_to(root)
    return target


def png(width, height, pixels):
    """Encode the bottom-up offscreen RGBA buffer without touching bpy datablocks."""

    def chunk(name, body):
        return struct.pack(">I", len(body)) + name + body + struct.pack(">I", zlib.crc32(name + body))

    header = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    stride = width * 4
    rows = b"".join(b"\0" + pixels[y * stride : (y + 1) * stride] for y in reversed(range(height)))
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", zlib.compress(rows, 2))
        + chunk(b"IEND", b"")
    )


def screenshot():
    for win in bpy.context.window_manager.windows:
        for area in win.screen.areas:
            if area.type != "VIEW_3D":
                continue
            region = next((r for r in area.regions if r.type == "WINDOW"), None)
            if not region:
                continue
            with bpy.context.temp_override(window=win, area=area, region=region):
                # A detached Android surface need not have a composited window.
                # Read an independent viewport render when the GPU context survives.
                with contextlib.suppress(
                    ImportError, RuntimeError, AttributeError, TypeError, ValueError, BufferError
                ):
                    import gpu

                    space = area.spaces.active
                    view = space.region_3d
                    scale = min(1.0, 1280 / max(region.width, region.height, 1))
                    w, h = [max(1, int(scale * v)) for v in (region.width, region.height)]
                    target = gpu.types.GPUOffScreen(w, h)
                    try:
                        target.draw_view3d(
                            win.scene,
                            win.view_layer,
                            space,
                            region,
                            view.view_matrix,
                            view.window_matrix,
                            do_color_management=True,
                        )
                        pixels = memoryview(target.texture_color.read()).tobytes()
                        if len(pixels) == w * h * 4:
                            return (w, h, pixels)
                    finally:
                        target.free()
                with tempfile.TemporaryDirectory() as td:
                    file = Path(td) / "view.png"
                    if "FINISHED" not in bpy.ops.screen.screenshot_area(filepath=str(file)):
                        raise RuntimeError("此设备暂时无法离屏截图，请短暂切到 Blender 后重试截图")
                    return file.read_bytes()
    raise ValueError("请打开一个 3D 视口")


def capture(state):
    """Only the Blender thread creates snapshots. Other threads copy immutable values."""
    scene = bpy.context.scene
    state["snapshot"] = (
        time.monotonic(),
        {
            "name": scene.name,
            "file": bpy.data.filepath,
            "object_count": len(scene.objects),
            "objects": [{"name": o.name, "type": o.type} for o in itertools.islice(scene.objects, 80)],
            "materials_count": len(bpy.data.materials),
        },
    )


def scene_info(state, request, cached):
    snapshot = state.get("snapshot")
    if snapshot is None:
        raise ValueError("尚未获取场景，请短暂唤醒 Blender 后重试")
    taken, summary = snapshot
    now = time.monotonic()
    result = dict(
        summary,
        cached=cached,
        protocol=2,
        python_enabled=bool(state["allow"]),
        scene_age_ms=max(0, round((now - taken) * 1000)),
        main_thread_age_ms=max(0, round((now - state["tick"]) * 1000)),
    )
    if cached:
        result["notice"] = "这是上次同步的场景快照。请在 Blender 恢复响应后重新核对场景，再执行修改。"
    if request.get("project") and state["root"]:
        result["exchange"] = str(exchange(state, request["project"]))
    return result


def handle(state, request):
    cmd = request["type"]
    args = request.get("params") or {}
    if cmd == "get_scene_info":
        capture(state)
        return scene_info(state, request, False)
    if cmd == "get_object_info":
        o = bpy.context.scene.objects.get(args["name"])
        if not o:
            raise ValueError("当前场景没有该对象")
        return {
            "name": o.name,
            "type": o.type,
            "location": list(o.location),
            "rotation": list(o.rotation_euler),
            "scale": list(o.scale),
            "dimensions": list(o.dimensions),
            "materials": [s.name for s in o.material_slots],
            "vertices": len(o.data.vertices) if o.type == "MESH" else None,
        }
    if cmd == "get_viewport_screenshot":
        return screenshot()
    if cmd == "execute_code":
        if not state["allow"]:
            raise PermissionError("请在 Blender 的 BEM Studio 面板手动允许 Python 操作")
        output = io.StringIO()
        scope = {
            "bpy": bpy,
            "studio_exchange": str(state.get("workspace") or exchange(state, request["project"])),
            "__name__": "__bem_studio__",
        }
        with contextlib.redirect_stdout(output):
            exec(compile(args["code"], "<BEM Studio>", "exec"), scope, scope)
        return {"executed": True, "result": output.getvalue()[-65536:]}
    raise ValueError("不支持的场景操作")


def file_request(state, request):
    """Run in an authenticated worker, never wait for the Blender event loop."""
    cmd = request["type"]
    args = request["params"]
    project = request["project"]
    if cmd == "begin_put":
        path = checked(exchange(state, project), args["path"])
        overwrite = args.get("overwrite") is True
        if path.exists() and not overwrite:
            raise FileExistsError(path.name)
        path.parent.mkdir(parents=True, exist_ok=True)
        job = secrets.token_hex(12)
        with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".studio-", delete=False) as f:
            state["jobs"][job] = {
                "tmp": Path(f.name),
                "dest": path,
                "project": project,
                "size": int(args["size"]),
                "overwrite": overwrite,
                "time": time.monotonic(),
            }
        return {"job": job}
    if cmd in ("put", "end_put", "cancel_put"):
        job = state["jobs"].get(args["job"])
        if not job or job["project"] != project:
            raise ValueError("传输已结束，请重新发送")
        tmp = job["tmp"]
        if cmd == "put":
            if tmp.stat().st_size != int(args["offset"]):
                raise OSError("接收进度已改变")
            part = base64.b64decode(args["data"], validate=True)
            if len(part) > _CHUNK or tmp.stat().st_size + len(part) > job["size"]:
                raise OSError("分片大小无效")
            with tmp.open("ab") as out:
                out.write(part)
            job["time"] = time.monotonic()
            return {"bytes": tmp.stat().st_size}
        state["jobs"].pop(args["job"])
        try:
            if cmd == "cancel_put":
                return {}
            if tmp.stat().st_size != job["size"]:
                raise OSError("文件传输尚未完成")
            if job["overwrite"]:
                os.replace(tmp, job["dest"])
            else:
                # Shared storage on Android often does not implement link(2).
                with job["dest"].open("xb"):
                    pass
                try:
                    os.replace(tmp, job["dest"])
                except OSError:
                    job["dest"].unlink(missing_ok=True)
                    raise
            return {"path": str(job["dest"]), "bytes": job["size"]}
        finally:
            tmp.unlink(missing_ok=True)
    if cmd == "read_chunk":
        path = checked(exchange(state, project), args["path"])
        stat = path.stat()
        stamp = f"{stat.st_size}-{stat.st_mtime_ns}"
        if args.get("stamp") not in (None, stamp):
            raise OSError("传输期间源文件发生变化")
        with path.open("rb") as source:
            source.seek(int(args["offset"]))
            data = source.read(_CHUNK)
            after = os.fstat(source.fileno())
            if (after.st_size, after.st_mtime_ns) != (stat.st_size, stat.st_mtime_ns):
                raise OSError("传输期间源文件发生变化")
        return {"size": stat.st_size, "stamp": stamp, "data": base64.b64encode(data).decode()}
    raise ValueError("未知 Studio 请求")


def fail(code, message):
    return dict(status="error", code=code, message=message)


def connected(conn):
    try:
        readable, _, _ = select.select([conn], [], [], 0)
        return not readable or bool(conn.recv(1, socket.MSG_PEEK))
    except (OSError, ValueError):
        return False


def scene_request(state, request, conn):
    query = request["type"] == "get_scene_info"
    future = Future()
    deadline = time.monotonic() + (0.8 if query else 3.0)
    with state["lock"]:
        active = state["pending"]
        if active is None:
            state["pending"] = (future, deadline, request, conn)
    if active is not None:
        if query and state.get("snapshot"):
            return dict(status="success", result=scene_info(state, request, True))
        return fail("blender_busy", "Blender 正在处理另一项任务，当前请求未执行。")
    try:
        try:
            reply = future.result(timeout=max(0, deadline - time.monotonic()))
        except WaitExpired:
            # A timeout before dispatch must never turn into an edit on resume.
            if future.cancel():
                if query and state.get("snapshot"):
                    return dict(status="success", result=scene_info(state, request, True))
                return fail("main_unavailable", "Blender 暂停处理，当前请求未执行。请唤醒后先读取场景。")
            # Version 2 only. Let the caller distinguish a long edit from
            # an unresponsive cached Android process without retrying it.
            if request.get("notify_started") is True:
                ack = dict(status="running", bridge="bem-studio", request_id=request["request_id"])
                conn.sendall(json.dumps(ack).encode() + b"\n")
            try:
                reply = future.result(timeout=175)
            except WaitExpired:
                return fail(
                    "outcome_unknown", "Blender 已开始操作，尚未收到结果。先核对场景，请勿重复执行。"
                )
        if request["type"] == "get_viewport_screenshot" and reply["status"] == "success":
            raw = reply["result"]
            if isinstance(raw, tuple):
                raw = png(*raw)
            reply["result"] = {"data": base64.b64encode(raw).decode()}
        return reply
    except CancelledError:
        return fail("cancelled", "插件连接已停止。")
    finally:
        if future.cancelled():
            with state["lock"]:
                if state["pending"] and state["pending"][0] is future:
                    state["pending"] = None


def expired(request):
    # Both Android apps share the device clock. Include the time spent in a
    # frozen app's socket backlog in the dispatch deadline.
    return "expires_ms" in request and int(request["expires_ms"]) < time.time() * 1000


def route(state, request, conn):
    cmd = request["type"]
    if state["stop"].is_set() or expired(request):
        return fail("expired", "操作已过期，未执行。")
    if cmd == "execute_code" and not state["allow"]:
        return fail("python_disabled", "请在 Blender 的 BEM Studio 面板手动允许 Python 操作")
    key = request.get("request_id")
    if key and cmd in {"execute_code", "begin_put", "end_put"}:
        with state["lock"]:
            if key in state["seen"]:
                return fail("already_seen", "相同请求已收到。先查看场景或文件，防止重复修改。")
            state["seen"][key] = time.monotonic()
    if cmd in _FILES:
        with state["files"]:
            if state["stop"].is_set() or expired(request) or not connected(conn):
                return fail("expired", "传输请求已过期，未执行。")
            return dict(status="success", result=file_request(state, request))
    if cmd in _SCENE:
        return scene_request(state, request, conn)
    return fail("unknown", "未知 Studio 请求")


def client(state, conn):
    try:
        with conn, conn.makefile("rb") as stream:
            conn.settimeout(12)
            while not state["stop"].is_set():
                line = stream.readline(2 * 1024 * 1024)
                if not line.endswith(b"\n"):
                    return
                request = json.loads(line)
                token = request.pop("token", "")
                paired = isinstance(token, str) and secrets.compare_digest(token, state["token"])
                reuse = False
                if not paired:
                    reply = fail("pairing", "请在 BEM Studio 中输入当前配对码")
                else:
                    reuse = request.get("keep_open") is True and request.get("type") in _FILES
                    try:
                        reply = route(state, request, conn)
                    except (ValueError, TypeError, AttributeError, KeyError, RuntimeError, OSError) as e:
                        reply = fail("invalid", str(e))
                reply.update(bridge="bem-studio", request_id=request.get("request_id"), keep_open=reuse)
                conn.sendall(
                    json.dumps(reply, ensure_ascii=False, separators=(",", ":")).encode() + b"\n"
                )
                if not reuse:
                    return
    except (OSError, ValueError, TypeError, AttributeError):
        pass
    finally:
        with state["lock"]:
            state["clients"].discard(conn)


def collect(state, now, all_jobs=False):
    with state["files"]:
        for key, job in list(state["jobs"].items()):
            if all_jobs or now - job["time"] > 180:
                with contextlib.suppress(OSError):
                    job["tmp"].unlink(missing_ok=True)
                state["jobs"].pop(key)
    with state["lock"]:
        state["seen"] = {k: t for k, t in state["seen"].items() if now - t < 300}


def listen(state):
    # A queued or long render cannot block file delivery or status queries.
    next_gc = time.monotonic() + 30
    try:
        while not state["stop"].is_set():
            now = time.monotonic()
            if now >= next_gc:
                collect(state, now)
                next_gc = now + 30
            try:
                conn, _ = state["socket"].accept()
            except TimeoutError:
                continue
            except OSError:
                break
            with state["lock"]:
                if state["stop"].is_set() or len(state["clients"]) >= 4:
                    conn.close()
                    continue
                state["clients"].add(conn)
            threading.Thread(target=client, args=(state, conn), daemon=True).start()
    finally:
        collect(state, time.monotonic(), True)


def drain():
    """Only this timer dispatches bpy commands. Transfers never need it."""
    state = _state
    if not state:
        return None
    now = state["tick"] = time.monotonic()
    with state["lock"]:
        pending = state["pending"]
        if pending is not None and pending[0].running():
            return 0.15
        if pending is not None and not pending[0].set_running_or_notify_cancel():
            state["pending"] = pending = None
    if pending is None:
        if not state.get("snapshot") or now - state["snapshot"][0] >= 2:
            with contextlib.suppress(Exception):
                capture(state)
        return 0.15
    future, deadline, request, conn = pending
    try:
        if now > deadline or expired(request) or not connected(conn) or state["stop"].is_set():
            if request["type"] == "get_scene_info" and state.get("snapshot"):
                reply = dict(status="success", result=scene_info(state, request, True))
            else:
                reply = fail("expired", "请求已过期，未执行。")
        else:
            reply = dict(status="success", result=handle(state, request))
    except BaseException:
        reply = fail("blender", traceback.format_exc(limit=4)[-3000:])
    if request["type"] == "execute_code":
        with contextlib.suppress(Exception):
            capture(state)
    with state["lock"]:
        state["pending"] = None
    future.set_result(reply)
    return 0.06 if state is _state else None


def stop():
    global _state
    state, _state = _state, None
    if not state:
        return
    state["stop"].set()
    state["socket"].close()
    if bpy.app.timers.is_registered(drain):
        bpy.app.timers.unregister(drain)
    with state["lock"]:
        if state["pending"] is not None:
            state["pending"][0].cancel()
        clients = list(state["clients"])
    for conn in clients:
        with contextlib.suppress(OSError):
            conn.shutdown(socket.SHUT_RDWR)


class BEM_OT_connect(bpy.types.Operator):
    bl_idname = "bem_studio.connect"
    bl_label = "开始连接"

    def execute(self, context):
        global _state
        if _state:
            stop()
            return {"FINISHED"}
        server = socket.socket()
        try:
            server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            server.bind(("127.0.0.1", 9876))
            server.settimeout(0.5)
            server.listen(3)
        except OSError as error:
            server.close()
            self.report({"ERROR"}, f"请先关闭同端口的其他插件。{error}")
            return {"CANCELLED"}
        folder = bpy.utils.user_resource("DATAFILES", path="bem-studio/exchange", create=True)
        _state = dict(
            socket=server,
            stop=threading.Event(),
            root=Path(folder).resolve() if folder else None,
            lock=threading.Lock(),
            files=threading.Lock(),
            tick=time.monotonic(),
            pending=None,
            clients=set(),
            seen={},
            token=secrets.token_hex(8),
            allow=False,
            jobs={},
        )
        with contextlib.suppress(Exception):
            capture(_state)
        threading.Thread(target=listen, args=(_state,), daemon=True).start()
        bpy.app.timers.register(drain, first_interval=0.15, persistent=True)
        return {"FINISHED"}


class BEM_OT_allow(bpy.types.Operator):
    bl_idname = "bem_studio.allow"
    bl_label = "允许 Studio 执行 Python"
    bl_description = "配对的本机应用可修改场景，并访问 Blender 有权访问的文件。请仅连接可信应用"

    def invoke(self, context, event):
        if _state and not _state["allow"]:
            return context.window_manager.invoke_confirm(self, event)
        return self.execute(context)

    def execute(self, context):
        if _state:
            _state["allow"] = not _state["allow"]
        return {"FINISHED"}


class BEM_OT_copy(bpy.types.Operator):
    bl_idname = "bem_studio.copy"
    bl_label = "复制配对码"

    def execute(self, context):
        if _state:
            context.window_manager.clipboard = _state["token"]
        return {"FINISHED"}


class BEM_PT_studio(bpy.types.Panel):
    bl_idname = "BEM_PT_studio"
    bl_label = "BEM Studio"
    bl_space_type = "VIEW_3D"
    bl_region_type = "UI"
    bl_category = "BEM Studio"

    def draw(self, context):
        ui = self.layout
        ui.label(text="仅本机 · 127.0.0.1:9876")
        ui.operator("bem_studio.connect", text="断开" if _state else "开始连接")
        if _state:
            ui.label(text=_state["token"])
            ui.operator("bem_studio.copy")
            ui.label(text="文件传输独立于视口刷新")
            ui.label(text="仅对可信应用开启 Python")
            ui.operator(
                "bem_studio.allow",
                text="关闭 Python 操作" if _state["allow"] else "允许 Python 操作",
                depress=_state["allow"],
            )


_CLASSES = (BEM_OT_connect, BEM_OT_allow, BEM_OT_copy, BEM_PT_studio)


def register():
    for cls in _CLASSES:
        bpy.utils.register_class(cls)


def unregister():
    stop()
    for cls in reversed(_CLASSES):
        bpy.utils.unregister_class(cls)


if __name__ == "__main__":
    register()
