# Blender 与 Python 运行环境

Studio 使用创作者自己选择的 Blender。构建脚本只生成 Studio 私有的 Python、uv、两套 MCP 进程与配套插件文件。它不会安装 Blender，也不会改动系统 Python、PATH 或 Blender 首选项。

## 生成与验证

在 Windows x64 的仓库根目录运行。构建机使用 Python 3.10 或以上。首次执行需要访问 Python 官网、PyPI 和 Blender Lab 的发布仓库。依赖齐备后用 `--offline` 从 `build/runtime-cache/` 重建。

```powershell
python -B -X utf8 scripts/runtime/stage.py
python -B -X utf8 scripts/runtime/stage.py --offline
python -B -X utf8 scripts/runtime/smoke.py --codex runtime/codex/bin/codex.exe
```

前两条任选一条。构建先在临时目录执行验证，再替换 `runtime/` 下的四个目录。重建前退出占用这些组件的 Studio 和 MCP 进程。第三条额外核对桌面端随附的 Codex 引擎。

| 目录 | 来源与用途 |
| --- | --- |
| `runtime/python` | [CPython 3.14.11 Windows 嵌入版](https://www.python.org/ftp/python/3.14.11/) 与锁定的 PyPI 依赖，含 NumPy、Pillow、zstandard、MCP SDK 1.30.0 |
| `runtime/uv` | [uv 0.14.0](https://pypi.org/project/uv/0.14.0/) 与 uvx |
| `runtime/blender-community` | [MCP for Blender 2.7.0](https://pypi.org/project/mcp-for-blender/2.7.0/)，默认选择。手动安装文件为 `addon/addon.py` |
| `runtime/blender-official` | [Blender Lab MCP 1.0.3](https://projects.blender.org/lab/blender_mcp/releases/tag/v1.0.3)，插件要求 Blender 5.1 或更新版本。手动安装文件为 `addon/mcp-1.0.3.zip` |

Python 以 `python314._pth` 限定查找路径，包含随包的 BEM 辅助脚本。调用时显式使用 `-B -X utf8`，尤其是包含中文的路径。个人扩展的额外依赖宜使用独立环境，不向安装目录写入凭据或用户包。各组件的来源、许可证及依赖清单随目录保存。更新时同步核对 `stage.py`、`requirements-win64.txt`、插件 API 和许可文件。

## MCP 注册

只注册当前选择的后端。服务使用 stdio 与 Agent 通信，使用本机回环地址连接 Blender 插件。社区版和官方版默认都占用 `127.0.0.1:9876`，手动切换前先停止原插件。启动进程时使用绝对路径，参数逐个传递。

| 配置 | 值 |
| --- | --- |
| 命令 | `runtime/python/python.exe` |
| 参数 | `-B`、`-X`、`utf8`、所选目录内的 `launch.py` |
| 官方 CLI | 用 `BLENDER_PATH` 指向选中的 Blender 可执行程序 |
| Blender Skills | 用 `BLENDER_EXE` 指向同一程序 |
| 非默认端口 | 手动配置时社区版使用 `BLENDER_PORT`，官方版使用 `BLENDER_MCP_PORT`。自动会话使用默认端口 |

社区 MCP 服务启动时关闭其遥测和更新检查。插件可在 Blender 中执行 Python，只启用可信来源。模型生成、云渲染和其他外部服务需单独授权。MCP 可列出工具，只说明协议可用。要操作场景，还需正确版本的 Blender 插件正在运行。

## 临时 Blender 会话

仅在用户明确选择启动时调用。下例使用社区版，可省略 `--blend` 打开新场景。

```powershell
.\runtime\python\python.exe -B -X utf8 .\runtime\blender-community\session.py --blender "C:\路径\blender.exe" --blend "D:\工程\模型.blend"
```

启动器先尝试独占绑定回环端口，不探测已有服务。它为新进程分配临时用户目录，以 `--factory-startup --disable-autoexec` 打开指定文件，再运行受信的启动脚本。脚本在内存中关闭首选项自动保存，只为本次会话启用所选插件，跳过社区版旧场景设置迁移，并检查监听状态。独立辅助进程在 Blender 退出时清理临时目录。首次启用无需手动安装。此模式不加载创作者平日的自定义界面与插件，需要这些设置时可在已有 Blender 中手动启用配套插件。

官方版使用 `blender-official`。即使仅监听本机，Blender Lab 1.0.3 也检查 `bpy.app.online_access`。桌面端先询问是否允许本次进程联网，取消时不启动。命令行使用者可明确传入 `--allow-online`，仅官方版会传递 Blender 的 [`--online-mode` 参数](https://docs.blender.org/manual/en/5.1/advanced/command_line/arguments.html#network-options)。这会允许整个临时进程访问互联网，不写入个人偏好。需要离线使用时可选社区版。

启动器在标准输出返回一行 UTF-8 JSON，包含 `ok`、`code`、`backend`、`message`、`port` 和已知的 `pid`。退出码与 `code` 对应。

| 代码 | 含义 |
| --- | --- |
| 0 | 插件已在新会话中启动 |
| 2 | Blender 或工程文件路径无效 |
| 3 | 端口已占用或不可用，保留现有会话 |
| 4 | 加载失败。检查插件、临时目录和文件兼容性 |
| 5 | 版本、后台模式或官方插件网络权限与要求不符 |
| 6 | 等待启动超过 90 秒。先检查现有窗口，启动器不会强制关闭 Blender |

自动化验证使用模拟场景，不启动用户的 Blender。另在 Windows 上使用 Steam Blender 5.3.1 验证了两套插件注册、默认场景读取、视口截图、临时配置与退出清理。实机测试还覆盖了社区版端口冲突与官方版未获联网许可时的行为。
