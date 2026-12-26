"""BEM Studio Android. Scoped stdio project, paired or headless MCP endpoints."""

from __future__ import annotations

import atexit
import base64
import contextlib
import json
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

MODE = sys.argv[1]
ROOT = Path(os.environ["BEM_WORKSPACE"]).resolve(strict=True)
TOKEN = os.environ.pop("BEM_BLENDER_TOKEN", "")
CHUNK = 384 * 1024
TEXT = {"type": "string"}
BOOL = {"type": "boolean"}
FILE = {"type": "string", "description": "工程相对路径，不能使用 .."}
TOOLS = {}


def tool(name, description, props, required=(), *, read=False):
    TOOLS[name] = dict(
        name=name,
        description=description,
        inputSchema={
            "type": "object",
            "properties": props,
            "required": list(required),
            "additionalProperties": False,
        },
        annotations={"readOnlyHint": read},
    )


if MODE == "project":
    tool("list_files", "列出工程目录中的文件与大小。", {"path": FILE}, read=True)
    tool(
        "read_text",
        "读取工程 UTF-8 文本，可选字符偏移量。",
        {"path": FILE, "offset": {"type": "integer", "minimum": 0}},
        ["path"],
        read=True,
    )
    tool(
        "write_text",
        "在工程中新建 UTF-8 文本。修改已有文件需明确指定 overwrite。",
        {"path": FILE, "text": TEXT, "overwrite": BOOL},
        ["path", "text"],
    )
    tool(
        "bem_tools",
        "调用本机 BEM CLI。传入参数数组，不含命令名。先使用 --help，路径使用工程相对路径。",
        {"args": {"type": "array", "items": TEXT}},
        ["args"],
    )
elif MODE == "headless":
    from headless import Backend

    backend = Backend(ROOT)
    atexit.register(backend.close)
    if len(sys.argv) > 2:
        try:
            info = backend.action(sys.argv[2:])
            print(json.dumps({"ok": True, **info}, ensure_ascii=False), flush=True)
        except Exception as exc:
            print(
                json.dumps({"ok": False, "backend": "headless", "error": str(exc)}, ensure_ascii=False),
                flush=True,
            )
            raise SystemExit(2) from None
        raise SystemExit(0)
    tool(
        "get_scene_info",
        "读取 Studio 后台 Blender 的当前场景和自动保存路径。直接使用当前工作区，无需外部 Blender。",
        {},
        read=True,
    )
    tool(
        "get_object_info", "读取当前场景对象、变换、材质及网格规模。", {"name": TEXT}, ["name"], read=True
    )
    tool(
        "open_blend",
        "打开用户指定的工程内 .blend 文件进入后台工作副本。禁止自动执行内嵌脚本。",
        {"path": FILE},
        ["path"],
    )
    tool(
        "save_blend_copy", "将后台场景另存为工程内的新 .blend 文件，保留原稿。", {"path": FILE}, ["path"]
    )
    if backend.allow:
        tool(
            "execute_blender_code",
            "在后台 Blender 执行已授权的 Python。使用 bpy、studio_exchange 和 print，无需活动窗口。成功后自动保存工作副本。",
            {"code": TEXT},
            ["code"],
        )
    tool(
        "get_viewport_screenshot",
        "使用后台 Blender 渲染场景缩略图，Cycles 不可用时改用 CPU 几何白模。",
        {},
    )
elif MODE == "blender":
    tool(
        "get_scene_info",
        "读取 Android Blender 场景、对象和交换目录。cached=true 表示旧快照，修改前应先获取实时场景。",
        {},
        read=True,
    )
    tool("get_object_info", "读取场景对象、变换、材质及网格规模。", {"name": TEXT}, ["name"], read=True)
    tool(
        "execute_blender_code",
        "在已连接的 Blender 主线程运行 Python，使用 bpy，print 返回结果。执行前核对场景。",
        {"code": TEXT},
        ["code"],
    )
    if TOKEN:
        tool(
            "get_viewport_screenshot",
            "获取 Blender 3D 视图，优先离屏绘制。视口不可用时会返回具体提示。",
            {},
        )
        tool(
            "send_project_file",
            "从 Studio 复制一个工程文件到 Blender 交换目录，保留相对路径。",
            {"path": FILE, "overwrite": BOOL},
            ["path"],
        )
        tool(
            "receive_project_file",
            "将 Blender 交换目录内的文件取回 Studio，保留相对路径。",
            {"path": FILE, "overwrite": BOOL},
            ["path"],
        )
else:
    raise SystemExit("Unknown Studio tools")


def path_for(raw):
    path = Path(raw)
    if ".." in path.parts:
        raise ValueError("请使用工程内的路径")
    path = (ROOT / path).resolve()
    path.relative_to(ROOT)
    return path


def project(name, args):
    if name == "bem_tools":
        argv = args["args"]
        if not isinstance(argv, list) or not all(isinstance(arg, str) for arg in argv):
            raise ValueError("参数应为字符串数组")
        for item in argv:
            # BEM CLI can accept --output=PATH as well as standalone path values.
            candidate = item.partition("=")[2] if item.startswith("-") and "=" in item else item
            if not candidate.startswith("-"):
                path_for(candidate)
        with tempfile.TemporaryFile() as stream:
            run = subprocess.run(
                [sys.executable, "-B", "/opt/bem/bem_tool.py", *argv],
                cwd=ROOT,
                stdin=subprocess.DEVNULL,
                stdout=stream,
                stderr=subprocess.STDOUT,
                timeout=280,
            )
            size = stream.tell()
            stream.seek(0)
            text = stream.read(96 * 1024).decode("utf-8", "replace")
            return {"exitCode": run.returncode, "report": text, "truncated": size > 96 * 1024}
    path = path_for(args.get("path", "."))
    if name == "list_files":
        return [
            {"name": p.name, "directory": p.is_dir(), "bytes": p.stat().st_size}
            for p in sorted(path.iterdir())
            if p.name not in (".git", ".bemstudio") and not p.is_symlink()
        ]
    if name == "read_text":
        pos = max(int(args.get("offset", 0)), 0)
        with path.open(encoding="utf-8-sig") as source:
            while pos:
                s = source.read(min(65536, pos))
                if not s:
                    return ""
                pos -= len(s)
            return source.read(65536)
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        staged = Path(tmp.name)
    try:
        staged.write_text(args["text"], encoding="utf-8")
        publish(staged, path, args.get("overwrite") is True)
    finally:
        staged.unlink(missing_ok=True)
    return {"path": str(path.relative_to(ROOT)), "bytes": path.stat().st_size}


def publish(staged, path, overwrite):
    if overwrite:
        os.replace(staged, path)
    else:
        # Android shared storage may not support hard links.
        with path.open("xb"):
            pass
        try:
            os.replace(staged, path)
        except OSError:
            path.unlink(missing_ok=True)
            raise


def read_reply(conn, timeout):
    deadline = time.monotonic() + timeout
    buf = bytearray()
    while len(buf) < 40 * 1024 * 1024:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError
        conn.settimeout(remaining)
        part = conn.recv(131072)
        if not part:
            break
        buf.extend(part)
        # The community add-on sends one unframed JSON object. The paired
        # add-on sends newline-delimited frames and can reuse a transfer socket.
        if TOKEN:
            if b"\n" not in part:
                continue
            line, _, tail = buf.partition(b"\n")
            value = json.loads(line)
            if value.get("status") == "running":
                deadline = time.monotonic() + 181
                buf = bytearray(tail)
                if b"\n" not in buf:
                    continue
                value = json.loads(buf)
            return value
        if part.rstrip().endswith(b"}"):
            try:
                return json.loads(buf)
            except (UnicodeError, json.JSONDecodeError):
                continue
    raise ConnectionError("响应不完整")


class BlenderLink:
    def __init__(self):
        self.conn = None

    def close(self):
        if self.conn is not None:
            self.conn.close()
            self.conn = None

    def ask(self, command, **params):
        msg = {"type": command, "params": params}
        long = command in ("execute_code", "get_viewport_screenshot")
        if TOKEN:
            # Older Studio add-ons do not acknowledge started work. Negotiate
            # using a read, never by sending a speculative mutation.
            modern = False
            if long:
                summary = self.ask("get_scene_info")
                modern = summary.get("protocol") == 2
                if summary.get("cached"):
                    raise RuntimeError("Blender 主线程当前没有响应，此次操作未执行。恢复后请先核对场景。")
            msg.update(
                token=TOKEN,
                project=os.environ["BEM_PROJECT_ID"],
                request_id=secrets.token_hex(12),
                expires_ms=int(time.time() * 1000) + 8000,
                notify_started=modern,
                keep_open=command in {"begin_put", "put", "read_chunk"},
            )
        data = json.dumps(msg, ensure_ascii=False, separators=(",", ":")).encode() + b"\n"
        if self.conn is None:
            try:
                self.conn = socket.create_connection(("127.0.0.1", 9876), timeout=3)
            except (OSError, TimeoutError) as e:
                raise RuntimeError(
                    "尚未连接 Blender。请确认插件已启动，或短暂唤醒 Blender。当前操作未发送。"
                ) from e
        try:
            self.conn.settimeout(8)
            self.conn.sendall(data)
            response = read_reply(self.conn, 180 if long and not msg.get("notify_started") else 8)
            if TOKEN and response.get("bridge") != "bem-studio":
                raise RuntimeError("插件已切换，请在 Studio 中更新配对")
            if response.get("request_id") not in (None, msg.get("request_id")):
                raise RuntimeError("收到其他请求的结果，操作状态未知，请先重新读取场景。")
            if response.get("status") != "success":
                raise RuntimeError(response.get("message", "Blender 无法执行操作"))
            if not msg.get("keep_open") or not response.get("keep_open"):
                self.close()
            return response["result"]
        except Exception:
            self.close()
            raise


def ask(command, **params):
    with contextlib.closing(BlenderLink()) as link:
        return link.ask(command, **params)


def transfer(name, args, ask):
    path = path_for(args["path"])
    rel = path.relative_to(ROOT).as_posix()
    overwrite = args.get("overwrite") is True
    if name == "send_project_file":
        with path.open("rb") as src:
            before = os.fstat(src.fileno())
            size = before.st_size
            job = ask("begin_put", path=rel, size=size, overwrite=overwrite)["job"]
            sent = 0
            try:
                while data := src.read(CHUNK):
                    ask("put", job=job, offset=sent, data=base64.b64encode(data).decode())
                    sent += len(data)
                after = os.fstat(src.fileno())
                if (after.st_size, after.st_mtime_ns) != (size, before.st_mtime_ns):
                    raise OSError("传输期间源文件发生变化")
                return ask("end_put", job=job)
            except Exception:
                with contextlib.suppress(OSError, ValueError, RuntimeError):
                    ask("cancel_put", job=job)
                raise
    path.parent.mkdir(exist_ok=True, parents=True)
    if path.exists() and not overwrite:
        raise FileExistsError(rel)
    offset = 0
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        stage = Path(tmp.name)
    try:
        with stage.open("wb") as dst:
            stamp = None
            while True:
                data = ask("read_chunk", path=rel, offset=offset, stamp=stamp)
                stamp = data["stamp"]
                chunk = base64.b64decode(data["data"], validate=True)
                dst.write(chunk)
                offset += len(chunk)
                if offset == data["size"]:
                    break
                if not chunk or offset > data["size"]:
                    raise OSError("文件长度发生变化")
        publish(stage, path, overwrite)
    finally:
        stage.unlink(missing_ok=True)
    return {"path": rel, "bytes": offset}


def call(name, args):
    if name not in TOOLS:
        raise ValueError("此工具在当前连接下不可用")
    if MODE == "project":
        value = project(name, args)
    elif MODE == "headless":
        value = backend.call(name, args)
        if name == "get_viewport_screenshot":
            content = [{"type": "image", "mimeType": "image/png", "data": value["data"]}]
            if value["renderer"] == "solid":
                content.append(
                    {"type": "text", "text": "CPU 几何白模预览，仅供检查形状，未显示材质与贴图。"}
                )
            return {"content": content}
    elif name in ("send_project_file", "receive_project_file"):
        with contextlib.closing(BlenderLink()) as link:
            value = transfer(name, args, link.ask)
    elif name == "get_viewport_screenshot":
        image = ask(name)
        return {"content": [{"type": "image", "mimeType": "image/png", "data": image["data"]}]}
    else:
        value = ask("execute_code" if name == "execute_blender_code" else name, **args)
    return {
        "content": [{"type": "text", "text": json.dumps(value, ensure_ascii=False)}],
        "isError": name == "bem_tools" and value["exitCode"] != 0,
    }


def dispatch(method, params):
    if method == "initialize":
        return {
            "protocolVersion": params.get("protocolVersion", "2025-06-18"),
            "capabilities": {"tools": {"listChanged": False}},
            "serverInfo": {
                "name": "bem-studio-" + MODE,
                "version": "0.1.0" if MODE == "project" else "0.2.0",
            },
        }
    if method == "tools/list":
        return {"tools": list(TOOLS.values())}
    if method == "tools/call":
        try:
            return call(params["name"], params.get("arguments") or {})
        except Exception as e:
            message = str(e)
            if TOKEN:
                message = message.replace(TOKEN, "[redacted]")
            if MODE == "blender" and isinstance(e, (ConnectionError, TimeoutError)):
                message = (
                    "连接中断，结果未确认。请唤醒 Blender 后先读取场景，不要重复执行可能已完成的操作。"
                )
            return {"isError": True, "content": [{"type": "text", "text": message}]}
    if method == "ping":
        return {}
    return None


for raw in sys.stdin.buffer:
    try:
        msg = json.loads(raw)
        if "id" not in msg:
            continue
        result = dispatch(msg.get("method"), msg.get("params") or {})
        response = {"jsonrpc": "2.0", "id": msg["id"]}
        if result is not None:
            response["result"] = result
        else:
            response["error"] = {"code": -32601, "message": "Unknown method"}
    except (ValueError, TypeError, AttributeError):
        response = {"jsonrpc": "2.0", "id": None, "error": {"code": -32600, "message": "Invalid request"}}
    print(json.dumps(response, ensure_ascii=False, separators=(",", ":")), flush=True)
