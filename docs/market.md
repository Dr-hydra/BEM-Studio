# 扩展商店

商店自带一份[推荐目录](../config/marketplace.json)。浏览时只读取安装包中的清单和 Studio 以前保存的目录快照，不需要先联网。浏览和刷新均不会运行扩展代码。

## 添加和刷新来源

在「扩展」的商店页展开「管理来源」。可以选择本地目录，或输入下列任意来源。

| 示例 | 作用 |
| --- | --- |
| `openai/plugins` | 读取公开 GitHub 仓库默认分支的目录 |
| `owner/repo@v1.2.0` | 固定到指定的分支、标签或提交 |
| `https://github.com/owner/repo` | 使用公开 GitHub 仓库网址 |
| 本地目录或 JSON 文件的绝对路径 | 读取用户选择的本地目录或指定清单 |

目录查找顺序为 `.agents/plugins/marketplace.json`、`marketplace.json`、`config/marketplace.json`。支持 [Codex 插件目录](https://developers.openai.com/codex/plugins/build/) 的 `plugins` 条目和 Studio 的 `items` 条目。对本地 Codex 插件，还可从对应的 `.codex-plugin/plugin.json` 读取说明。标记 `NOT_AVAILABLE` 的插件不展示。

点击刷新后，Studio 逐个读取自定义来源。失联的来源会保留上一次成功的结果。移除来源只删除该来源的本地目录快照，已安装内容和源仓库都保留。内置推荐清单随应用更新。

## 安装 Skill

只安装信任的扩展。确认安装后，Studio 从 GitHub Raw 获取目录指定版本的许可文件和该 Skill 的文件，先写入临时目录，核对文件路径、版本和 Skill 名称，再登记到扩展列表。下载失败时不替换已有内容。运行环境沿用本机配置，安装器不会运行上游脚本或自动安装其依赖。

内置推荐的 Blender 专项 Skills 与预装扩展使用同一上游版本。它们配套的 `run_in_blender.py` 依赖同级目录发现脚本。安装时 Studio 会从已预装的 `blender-core` 复制所需的入口和别名表，放在该扩展独立目录下的 `skills/blender-core/scripts/`。调用时以当前扩展的实际安装位置为准。

组合插件与 MCP 服务提供上游链接。请先了解安装条件、权限和费用，再按自己的需求导入。刷新目录不会自动连接服务、执行仓库命令或替换当前版本。

## 维护 Studio 目录

顶层 `name` 为来源名称，`items` 数组每项填写 `name`、`kind`、`description` 和 GitHub `repo`。可补充 `author`、`version`、`license`、`dependencies`。名称在单个来源内应唯一。

若希望提供单项 Skill 的直接安装，请参考内置推荐目录并补齐下列字段。

| 字段 | 含义 |
| --- | --- |
| `kind` | 填 `skill` |
| `repo` | 公开的 `owner/repo` |
| `revision` | 对应版本的完整 Git 提交标识 |
| `path` | Skill 在仓库内的目录。位于根目录时填 `.` |
| `files` | 相对 Skill 目录的完整文件清单，包含 `SKILL.md` 及依赖的脚本、资料和资源 |
| `license`、`licenseFile` | 许可证标识和相对仓库根目录的许可文件路径，文件路径默认为 `LICENSE` |

文件清单使用相对路径和正斜线。单个安装清单最多 128 项，每项不超过 16 MiB，累计不超过 64 MiB。超过直接安装范围的大型扩展可以从上游获取并手动导入。目录中的许可字段来自发布者，安装前仍应核对来源。
