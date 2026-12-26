# SPDX-License-Identifier: AGPL-3.0-only
"""Private, lazy Blender worker. Only the MCP process owns stdin/stdout.

The child runs this file as a Blender script; bpy stays on Blender's main thread.
There is no localhost listener, adb dependency or app focus requirement.
"""

from __future__ import annotations

import base64
import json
import os
import re
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import traceback
import uuid
from pathlib import Path


def send(sock, data):
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
    sock.sendall(struct.pack("!I", len(raw)) + raw)


def receive(sock):
    def take(n):
        out = bytearray()
        while len(out) < n:
            part = sock.recv(min(131072, n - len(out)))
            if not part:
                raise EOFError
            out.extend(part)
        return out

    size = struct.unpack("!I", take(4))[0]
    if size > 64 * 1024 * 1024:
        raise ValueError("后台响应过大，请拆分操作")
    return json.loads(take(size))


class Backend:
    """One bounded, sequential request stream per workspace/thread. Never replay."""

    def __init__(self, root):
        self.root = root
        self.allow = os.environ.get("BEM_HEADLESS_ALLOW_PYTHON") == "1"
        self.bin = (
            os.environ.get("BEM_HEADLESS_BIN")
            or os.environ.get("BEM_HEADLESS_BLENDER")
            or shutil.which("blender-headless")
        )
        self.process = self.link = self.log = self.profile = None
        self.uncertain = False

    def start(self):
        if not self.bin or not Path(self.bin).is_absolute() or not Path(self.bin).is_file():
            raise RuntimeError("未找到已安装的 Blender 后台组件")
        # Don't let a workspace python module shadow this script or Blender startup.
        env = {
            k: v
            for k, v in os.environ.items()
            if not k.startswith(("BEM_STUDIO_PRIVATE_", "BLENDER_USER_", "PYTHONPATH", "PYTHONSTARTUP"))
        }
        env["PYTHONNOUSERSITE"] = "1"
        # The APK's ELF entry is a symlink. Supply the Alpine shared resource
        # directory explicitly instead of guessing it from /proc/self/exe.
        resources = Path("/usr/share/blender/5.1")
        if resources.is_dir():
            env["BLENDER_SYSTEM_RESOURCES"] = str(resources)
            env["BLENDER_SYSTEM_SCRIPTS"] = str(resources / "scripts")
            env["BLENDER_SYSTEM_DATAFILES"] = str(resources / "datafiles")
            env["OPENBLAS_NUM_THREADS"] = "1"
            env["OMP_NUM_THREADS"] = "2"
        self.profile = tempfile.TemporaryDirectory(prefix="studio-blender-")
        for key in ("RESOURCES", "CONFIG", "DATAFILES", "SCRIPTS", "EXTENSIONS"):
            directory = Path(self.profile.name) / key.lower()
            directory.mkdir()
            env["BLENDER_USER_" + key] = str(directory)
        env["BEM_WORKSPACE"] = str(self.root)
        env["BEM_HEADLESS_ALLOW_PYTHON"] = "1" if self.allow else "0"
        self.log = tempfile.TemporaryFile()
        self.link, child = socket.socketpair()
        try:
            if os.name == "nt":
                child.set_inheritable(True)
                platform = {"close_fds": False, "creationflags": subprocess.CREATE_NO_WINDOW}
            else:
                platform = {"pass_fds": (child.fileno(),)}
            script = Path(__file__).resolve()
            self.process = subprocess.Popen(
                [
                    self.bin,
                    "--background",
                    "--factory-startup",
                    "--disable-autoexec",
                    "--offline-mode",
                    "-noaudio",
                    "--python-exit-code",
                    "70",
                    "--python",
                    str(script),
                    "--",
                    "studio-worker",
                    str(child.fileno()),
                ],
                cwd=script.parent,
                env=env,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=self.log,
                **platform,
            )
        finally:
            child.close()
        self.link.settimeout(80)
        ready = receive(self.link)
        if not ready.get("ready"):
            raise RuntimeError(ready.get("error") or "后台 Blender 初始化失败")

    def close(self):
        if self.link is not None:
            self.link.close()
            self.link = None
        if self.process is not None:
            try:
                self.process.wait(timeout=8)
            except subprocess.TimeoutExpired:
                self.process.kill()
                self.process.wait()
            self.process = None
        if self.log is not None:
            self.log.close()
            self.log = None
        if self.profile is not None:
            self.profile.cleanup()
            self.profile = None

    def action(self, argv):
        """Fixed UI actions, not a command dispatcher for arbitrary MCP operations."""
        self.allow = False
        extra = {}
        if len(argv) == 2 and argv[0] in ("--open", "--copy"):
            path = Path(argv[1])
            if path.is_absolute() or ".." in path.parts or path.suffix.lower() != ".blend":
                raise ValueError("请选择工作区内的 .blend 相对路径")
            if argv[0] == "--open":
                info = self.call("open_blend", {"path": argv[1]})
            else:
                extra["copy"] = self.call("save_blend_copy", {"path": argv[1]})
                info = self.call("get_scene_info", {})
        elif argv in (["--probe"], ["--thumbnail"]):
            info = self.call("get_scene_info", {})
            if argv == ["--thumbnail"]:
                image = self.call("get_viewport_screenshot", {})
                extra.update(thumbnail=image["data"], renderer=image["renderer"])
        else:
            raise ValueError("请单独选择 --probe、--open 文件、--copy 文件或 --thumbnail")
        keys = (
            "name",
            "object_count",
            "version",
            "checkpoint",
            "source",
            "file",
            "saved",
            "warning",
            "backend",
            "python_enabled",
            "cached",
            "protocol",
            "materials_count",
        )
        return {**{k: info[k] for k in keys if k in info}, **extra}

    def call(self, command, args):
        if command == "execute_blender_code" and not self.allow:
            raise PermissionError("未授权后台 Blender 执行 Python")
        if self.uncertain and command not in ("get_scene_info", "get_object_info"):
            raise RuntimeError("上一次后台操作结果未知，请先用 get_scene_info 重新读取场景")
        deadline = time.monotonic() + 264
        if self.process is not None and self.process.poll() is not None:
            self.close()
            if command != "get_scene_info":
                self.uncertain = True
                raise RuntimeError("后台 Blender 已退出，请先读取场景恢复进度。此次操作未发送。")
        if self.process is None:
            try:
                self.start()
            except (OSError, EOFError, ValueError, RuntimeError) as exc:
                detail = str(exc)
                if self.log:
                    self.log.seek(max(0, os.fstat(self.log.fileno()).st_size - 1200))
                    detail = detail or self.log.read().decode("utf8", "replace").strip()
                self.close()
                raise RuntimeError(f"无法启动后台 Blender，操作未发送。{detail or '进程已退出'}") from exc
        try:
            self.link.settimeout(max(2, deadline - time.monotonic()))
            send(self.link, {"type": command, "params": args})
            response = receive(self.link)
        except (OSError, ValueError, EOFError) as exc:
            self.close()
            self.uncertain = True
            raise RuntimeError(
                "后台 Blender 连接已中断，结果未知。请先重新读取场景，避免重复修改。"
            ) from exc
        if "error" in response:
            raise RuntimeError(response["error"])
        if command == "get_scene_info":
            self.uncertain = False
        return response["result"]


def private_path(root):
    # Project IDs are generated by Studio, never read from project content.
    key = os.environ.get("BEM_PROJECT_ID") or "local"
    if not re.fullmatch(r"[a-zA-Z0-9_-]{1,90}", key):
        raise ValueError("工作区 ID 不合法")
    folder = root
    for name in (".bemstudio", "headless", key):
        folder = folder / name
        if folder.is_symlink():
            raise ValueError("后台会话目录不可指向其他位置")
    target = folder / "working.blend"
    if target.is_symlink():
        raise ValueError("后台会话文件不可使用软链接")
    return target


def revision(path):
    try:
        info = path.stat()
    except FileNotFoundError:
        return None
    return info.st_ino, info.st_mtime_ns, info.st_size


class Session:
    def __init__(self, api, bridge):
        self.api = api
        self.bridge = bridge
        self.root = Path(os.environ["BEM_WORKSPACE"]).resolve(strict=True)
        self.allow = os.environ.get("BEM_HEADLESS_ALLOW_PYTHON") == "1"
        self.target = private_path(self.root)
        self.version = None
        self.dirty = False
        self.partial = False
        self.source = None
        self.restore_error = None
        self.state = {"tick": time.monotonic(), "allow": self.allow, "workspace": self.root, "root": None}
        self.api.context.preferences.filepaths.use_scripts_auto_execute = False
        # Keep any damaged work untouched. A subsequent explicit edit can
        # create a separate recovery session instead of blocking the project.
        directory = self.target.parent
        previous = sorted(
            (
                p
                for p in directory.glob("recovered-*.blend")
                if re.fullmatch(r"recovered-\d{1,24}\.blend", p.name) and not p.is_symlink()
            ),
            key=lambda p: p.name,
            reverse=True,
        )
        for path in [*previous, self.target]:
            if not path.is_file():
                continue
            try:
                before = revision(path)
                self.open(path)
            except (RuntimeError, ValueError, OSError) as error:
                self.restore_error = f"上次会话无法恢复，已保留该文件。{error}"
                continue
            self.target = path
            self.version = before
            # This local hint is for display only. Never open the path named in it.
            label = path.with_suffix(".source")
            if not label.is_symlink() and label.is_file():
                try:
                    with label.open(encoding="utf8") as file:
                        value = file.read(4097)
                    rel = Path(value)
                    if (
                        len(value) <= 4096
                        and rel.suffix.lower() == ".blend"
                        and not rel.is_absolute()
                        and ".." not in rel.parts
                    ):
                        self.source = rel.as_posix()
                except (UnicodeError, OSError, ValueError):
                    pass
            break
        if self.restore_error and self.version is None:
            self.target = directory / f"recovered-{time.time_ns()}.blend"

    def safe_path(self, raw):
        path = Path(raw)
        if path.is_absolute() or ".." in path.parts or path.suffix.lower() != ".blend":
            raise ValueError("请选择工作区内的 .blend 相对路径")
        target = (self.root / path).resolve()
        rel = target.relative_to(self.root)
        if not rel.parts or rel.parts[0] in (".git", ".bemstudio"):
            raise ValueError("请使用工程资料目录")
        return target

    def open(self, path):
        # Embedded text blocks, UI layouts and auto-running drivers are not authorization.
        if not path.is_file():
            raise FileNotFoundError(path.name)
        result = self.api.ops.wm.open_mainfile(filepath=str(path), load_ui=False, use_scripts=False)
        if "FINISHED" not in result:
            raise RuntimeError("无法读取该 .blend 文件")
        self.api.context.preferences.filepaths.use_scripts_auto_execute = False

    def save(self):
        if not self.dirty:
            return
        if (
            self.target.parent != private_path(self.root).parent
            or self.target.is_symlink()
            or revision(self.target) != self.version
        ):
            raise RuntimeError("其他进程已更新当前会话。已保留磁盘版本，请另存为新的 .blend。")
        self.target.parent.mkdir(parents=True, exist_ok=True)
        self.api.context.preferences.filepaths.save_version = 1
        result = self.api.ops.wm.save_as_mainfile(
            filepath=str(self.target), check_existing=False, relative_remap=True, compress=False
        )
        if "FINISHED" not in result:
            raise RuntimeError("无法保存后台会话，请另存副本")
        self.version = revision(self.target)
        self.dirty = False
        self.restore_error = None

    def copy(self, path):
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.exists():
            raise FileExistsError("目标文件已存在，请更换版本号或路径")
        temp = path.with_name(f".studio-{uuid.uuid4().hex}.blend")
        try:
            result = self.api.ops.wm.save_as_mainfile(
                filepath=str(temp), copy=True, relative_remap=True, check_existing=False
            )
            if "FINISHED" not in result:
                raise RuntimeError("无法保存 .blend 副本")
            # Reserve the exact destination without overwriting a concurrent export.
            with path.open("xb"):
                pass
            try:
                os.replace(temp, path)
            except OSError:
                path.unlink(missing_ok=True)
                raise
        finally:
            temp.unlink(missing_ok=True)
        return {"path": path.relative_to(self.root).as_posix(), "bytes": path.stat().st_size}

    def info(self):
        self.state["tick"] = time.monotonic()
        self.bridge.capture(self.state)
        data = self.bridge.scene_info(self.state, {}, False)
        data.update(
            backend="headless",
            version=self.api.app.version_string,
            exchange=str(self.root),
            checkpoint=self.target.relative_to(self.root).as_posix(),
            saved=not self.dirty and not self.partial and self.version is not None,
            python_enabled=self.allow,
            source=self.source,
        )
        if self.restore_error:
            data["warning"] = self.restore_error
        elif self.partial:
            data["warning"] = "上次脚本未完成，当前场景可能包含未保存的修改。请先检查。"
        return data

    def call(self, command, args):
        if command == "get_scene_info":
            return self.info()
        if command == "get_object_info":
            return self.bridge.handle(self.state, {"type": command, "params": args})
        if command == "open_blend":
            self.save()
            path = self.safe_path(args["path"])
            self.open(path)
            self.source = path.relative_to(self.root).as_posix()
            self.partial = False
            # Immediately switch Blender's active file away from the user's original.
            self.dirty = True
            self.save()
            label = self.target.with_suffix(".source")
            temp = label.with_name(f"{uuid.uuid4().hex}.tmp")
            try:
                with temp.open("x", encoding="utf8") as out:
                    out.write(self.source)
                os.replace(temp, label)
            except OSError:
                temp.unlink(missing_ok=True)
                self.source = None
            return self.info()
        if command == "save_blend_copy":
            return self.copy(self.safe_path(args["path"]))
        if command == "execute_blender_code":
            if not self.allow:
                raise PermissionError("未授权后台 Blender 执行 Python")
            self.dirty = True
            try:
                value = self.bridge.handle(self.state, {"type": "execute_code", "params": args})
            except BaseException:
                # A partial edit must not replace a healthy checkpoint.
                self.dirty = False
                self.partial = True
                raise
            self.partial = False
            self.save()
            value["checkpoint"] = self.target.relative_to(self.root).as_posix()
            return value
        if command == "get_viewport_screenshot":
            image, renderer = render_preview(self.api, self.bridge)
            return {"data": base64.b64encode(image).decode(), "renderer": renderer}
        raise ValueError("未知后台 Blender 工具")


def worker(fd):
    import importlib.util

    import bpy

    sys.dont_write_bytecode = True
    with socket.socket(fileno=fd) as pipe:
        try:
            script = Path(__file__).resolve().with_name("bem_studio.py")
            spec = importlib.util.spec_from_file_location("_studio_bridge", script)
            bridge = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(bridge)
            session = Session(bpy, bridge)
            os.chdir(session.root)
            send(pipe, {"ready": True})
        except BaseException:
            send(pipe, {"error": traceback.format_exc(limit=4)[-1200:]})
            return
        try:
            while True:
                try:
                    msg = receive(pipe)
                except EOFError:
                    break
                try:
                    response = {"result": session.call(msg["type"], msg["params"])}
                except BaseException as exc:
                    # Script authors benefit from line numbers. File actions are
                    # also shown in a small Android dialog and need a short reason.
                    error = (
                        traceback.format_exc(limit=5)
                        if msg["type"] == "execute_blender_code"
                        else str(exc)
                    )
                    response = {"error": error[-2400:] or type(exc).__name__}
                send(pipe, response)
        finally:
            session.save()


def render_preview(api, bridge):
    """Isolated, auto-framed CPU thumbnail. No Android surface or GPU required."""
    from mathutils import Vector

    api.context.view_layer.update()
    source = api.context.scene
    lo = hi = None
    objects = []
    for obj in source.objects:
        if obj.hide_render or obj.type in {"CAMERA", "LIGHT", "SPEAKER"}:
            continue
        objects.append(obj)
        if obj.type in {"EMPTY", "ARMATURE", "LATTICE"}:
            continue
        for corner in obj.bound_box:
            point = obj.matrix_world @ Vector(corner)
            if lo is None:
                lo = point.copy()
                hi = point.copy()
            else:
                for axis in range(3):
                    lo[axis] = min(lo[axis], point[axis])
                    hi[axis] = max(hi[axis], point[axis])
    if lo is None:
        raise ValueError("当前场景没有可渲染的模型")
    center = (lo + hi) * 0.5
    size = max(0.001, (hi - lo).length)
    direction = Vector((0.32, -1, 0.26)).normalized()
    if getattr(api.app.build_options, "cycles", False):
        try:
            return cycles_preview(api, source, objects, center, size, direction), "cycles"
        except (AttributeError, ImportError, RuntimeError, TypeError, ValueError, OSError, MemoryError):
            # Some mobile distributions omit the render add-on or CPU kernels.
            pass
    # Use Blender's own evaluated geometry, including modifiers and object transforms.
    # No material sampling, window creation, or pixel work on the Studio UI thread.
    side = 192
    deps = api.context.evaluated_depsgraph_get()
    dx = Vector((0, 0, 1)).cross(direction).normalized() * (size * 1.07 / side)
    dy = direction.cross(dx)
    origin = center + direction * (size * 2) - (dx + dy) * ((side - 1) * 0.5)
    sun = Vector((-0.7, -1, 1)).normalized()
    pixels = bytearray((233, 235, 232, 255)) * (side * side)
    hits = 0
    for y in range(side):
        start = origin + dy * y
        for x in range(side):
            hit, _, normal, _, obj, _ = source.ray_cast(deps, start, -direction, distance=size * 4)
            if hit and not obj.hide_render:
                light = round(72 + 125 * max(0, normal.dot(sun)) + 34 * max(0, normal.dot(direction)))
                offset = (side * y + x) * 4
                pixels[offset : offset + 4] = bytes((light - 7, light, light + 3, 255))
                hits += 1
            start += dx
    if not hits:
        raise RuntimeError("当前场景没有可显示的网格，请检查几何与可见性。")
    return bridge.png(side, side, pixels), "solid"


def cycles_preview(api, source, objects, center, size, direction):
    from mathutils import Vector

    data = api.data
    preview = data.scenes.new("Studio Snapshot")
    created = []
    resources = []
    try:
        preview.render.engine = "CYCLES"
        preview.cycles.device = "CPU"
        preview.cycles.samples = 3
        preview.cycles.max_bounces = 2
        preview.cycles.use_denoising = False
        preview.render.threads_mode = "FIXED"
        preview.render.threads = 2
        preview.render.resolution_x = preview.render.resolution_y = 512
        preview.render.resolution_percentage = 100
        preview.render.image_settings.file_format = "PNG"
        preview.render.image_settings.color_mode = "RGB"
        preview.render.image_settings.color_depth = "8"
        world = data.worlds.new("Studio Lighting")
        resources.append((data.worlds, world))
        world.color = (0.45, 0.45, 0.45)
        preview.world = world
        for obj in objects:
            preview.collection.objects.link(obj)
        camera = data.cameras.new("Studio Camera")
        resources.append((data.cameras, camera))
        camera.type = "ORTHO"
        camera.ortho_scale = size * 1.07
        camera.clip_start = size * 0.005
        camera.clip_end = size * 8
        eye = data.objects.new("Studio Camera", camera)
        created.append(eye)
        preview.collection.objects.link(eye)
        preview.camera = eye
        eye.location = center + direction * size * 2
        eye.rotation_euler = (-direction).to_track_quat("-Z", "Y").to_euler()
        sun = data.lights.new("Studio Key", "SUN")
        resources.append((data.lights, sun))
        sun.energy = 2.8
        key = data.objects.new("Studio Key", sun)
        created.append(key)
        key.rotation_euler = Vector((0.7, 1, -1)).to_track_quat("-Z", "Y").to_euler()
        preview.collection.objects.link(key)
        preview.frame_set(source.frame_current)
        with tempfile.TemporaryDirectory() as folder:
            dest = Path(folder) / "snapshot.png"
            preview.render.filepath = str(dest)
            if "FINISHED" not in api.ops.render.render(write_still=True, scene=preview.name):
                raise RuntimeError("CPU 场景预览失败")
            return dest.read_bytes()
    finally:
        data.scenes.remove(preview)
        for obj in created:
            data.objects.remove(obj, do_unlink=True)
        for library, resource in resources:
            library.remove(resource)


if __name__ == "__main__" and "studio-worker" in sys.argv:
    worker(int(sys.argv[-1]))
