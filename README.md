# BEM Studio

面向 Better Endfield 模型创作者的独立工作台。创作者可以让 AI 完成转换，也可以在 Blender 中参与编辑、比较效果，再交给 AI 继续处理。

**[下载 Windows 和 Android 版](https://github.com/Dr-hydra/BEM-Studio/releases/latest)** · [Windows 指南](docs/quickstart.md) · [安卓指南](docs/android.md) · [Better Endfield](https://github.com/Dr-hydra/Better-Endfield)

Android 首次公开测试，建议 ARM64 手机选择 `arm64-blender.apk`，x86_64 模拟器选择 `x86_64-blender.apk`。完整版内置后台 Blender，建模时不用打开另一个应用。只需处理文件、查看成品或使用外部插件时，也可选同架构的 `lite.apk`。已在 MuMu Android 15 验证部分流程，ARM64 真机兼容性仍待确认。

安装版运行 `setup.exe` 结尾的文件。便携版完整解压 `portable.zip` 后双击 `BEM Studio.exe`，保留旁边的 `runtime` 文件夹。两种版本功能相同。

打开工作区即可检查和预览 BEM。使用 AI 时再登录 ChatGPT 或配置兼容 Responses API 的服务。需要编辑模型时，Studio 可以连接本机 Blender。图生 3D 模型通过扩展接入。

[本地编译与打包](docs/build.md) · [架构与数据边界](docs/architecture.md) · [当前实现及验收](docs/status.md)

| 使用场景 | 参考 |
| --- | --- |
| 界面、快捷键、工程和对话 | [桌面交互](docs/design.md) |
| 校验成品、查看外观和材质 | [BEM 预览](docs/bem.md) |
| 连接本机 Blender | [两套 MCP 与临时会话](docs/blender-runtime.md) |
| 接入自定义 Skills 和插件目录 | [扩展商店](docs/market.md) |
| 调试模型服务与会话恢复 | [Codex 引擎](docs/engine.md) |

## 技术栈

| 层次 | 选型 | 职责 |
| --- | --- | --- |
| 桌面应用 | Tauri 2、Rust、React、TypeScript | 界面、工程文件、本地进程与环境管理 |
| Agent | Codex App Server，本地子进程，通过 stdio 交换 JSON-RPC 消息 | 会话、上下文压缩、工具调用、审批与任务控制 |
| Agent 模型服务 | Responses API | 可配置服务地址和模型，按服务能力验证视觉输入与工具调用 |
| 3D 预览 | Three.js、Rust | 延用 DSH 的外观与部件选择规则，按需解压网格和贴图 |
| 创作工具 | Python、BEM Tools、Blender、MCP、Skills | 转换、编辑、检查、打包。详见下方首版预装清单 |
| 工程存储 | JSON、SQLite、本地文件 | 工程清单、任务索引、修改记录、存档标记和产物。关键决策随工程保存，换会话后可恢复 |

## GUI 美术风格

视觉设计参考 [hhikr/endfield-ui-skill](https://github.com/hhikr/endfield-ui-skill) 的终末地工业风。以浅色底、深色文字和单一亮色为基调，强调色优先试用亮黄（`#FFFA00`）。标题用英文小字搭配粗体中文，主要按钮采用切角，交互动效简短。

背景斜纹和等高线保持低对比度，避开 3D 预览区，方便创作者判断模型轮廓和材质颜色。界面支持系统深色主题和减少动效。

## GUI 主布局

中央工作区以 AI 对话和任务进度为主。只读 3D 预览放在右侧可收起的面板，按需查看结果。暂不提供以只读预览为中心的布局。若后续嵌入 Blender 并支持直接编辑，再讨论中央编辑视图。

### 中间产物与成品预览

首版通过现成的 Blender MCP 连接独立运行的 Blender，处理制作过程中的模型、骨架和权重检查。完整 BEM 包沿用现有预览器检查外观选项和参数。自研 Blender MCP、专用插件和窗口嵌入留到后续评估。

首版同时提供 [社区版 MCP for Blender](https://github.com/ahujasid/mcp-for-blender) 和 [官方 Blender Lab MCP Server](https://www.blender.org/lab/mcp-server/)，默认选用社区版。用户可在扩展管理中切换或停用。两套共用一份 Blender，按需启动所选服务并启用对应插件。备用版本不常驻、不监听端口，也不向 Agent 重复注册工具。

支持复制当前视角或将截图作为对话附件，手动发送后交给模型分析。真实 Blender 场景的编辑与人工接管仍需实机验证。

## AI 对话与工作模式

输入区提供三种工作模式。模式决定 Agent 在哪些节点征求创作者意见，文件访问、外部上传和付费调用等权限单独管理。

| 模式 | 行为 |
| --- | --- |
| 全托管 | 根据目标自主规划、制作、检查和修复，遇到必须由用户决定的问题时再提问 |
| 协同制作 | 常规步骤自动执行，涉及外观取舍、材质替换或骨骼调整等重要决策时，展示影响并请创作者选择 |
| 规划模式 | 读取素材、分析可行性并提出方案，等用户确认后再开始制作 |

### 审批与执行权限

在输入框下方选择「按需审批」「自动审批」或「完全访问」。前两项使用工作区写入沙箱，由创作者或 Codex 审查代理处理适用的审批请求。自动审批可能额外消耗模型额度。完全访问允许跨目录读写、执行命令和联网，需单独确认，仅本次对话有效。规划模式始终只读。详见[选择审批方式](docs/quickstart.md#选择审批方式)。

### 持续工作模式

独立开关，默认关闭。选择全托管或切换工作模式都不会自动开启。关闭时仍完成当前任务所需的检查和修复。

用户主动开启后，Agent 围绕既定目标进行多轮制作、检查与改进。时间和 Token 预算均可选。目标达成、触及已设预算、需要用户决策或继续优化已无明显收益时，停止迭代并汇报进度。持续工作遵循当前工作模式和权限，规划模式仍需用户确认后才能开始制作。

### 执行过程显示

显示级别独立于工作模式。切换显示级别只改变对话区的信息展示，不影响任务执行、审批要求或模型推理强度。

| 级别 | 默认展示 |
| --- | --- |
| 精简 | 回复、任务进度和关键操作 |
| 标准（默认） | 展示执行步骤，推理摘要和工具详情默认折叠，可逐项展开 |
| 详细 | 自动展开可用的推理摘要、工具调用、参数和结果 |

推理摘要单独提供关闭、自动、简洁、详细四个选项。仅展示模型服务实际返回的摘要。关闭摘要或服务不支持时隐藏摘要区域，仍可查看执行步骤和工具记录。

## 工作区与共享经验

每个对话都绑定一个本地工作区，不提供临时会话或未归档会话。可以在已有工作区内直接新建对话，也可以先选择或新建目录。左侧按工作区组织对话，恢复对话时沿用原工作区。

| 层级 | 负责方 | 内容与范围 |
| --- | --- | --- |
| 会话上下文 | Codex | 当前对话的指令、工具调用与执行进度，支持压缩与恢复 |
| 工程记忆 | Studio | 同一工作区的对话共享骨骼映射、材质选择、已试方案和待办。关键决策随工程保存，切换对话后可立即读取 |
| 全局经验 | [Codex Memories](https://learn.chatgpt.com/docs/customization/memories) | Studio 使用独立的 `CODEX_HOME`，在本机各工作区之间复用建模技巧、排错经验和用户偏好，与日常 Codex 环境分开 |

优先复用 Codex 后台提取和整合经验的机制，首版不另建向量数据库。针对建模任务，记录症状、适用条件、处理方法和已知反例，区分推测、工具校验、预览检查与用户实机反馈。跨工程复用方法时，重新核对当前模型的骨骼编号、路径和偏移数值。

例如，换装后抬臂穿模时，可以提示对比原模型与新衣袖在同一姿势下的肩部权重。具体需要调整哪些顶点、调整多少，仍依据当前模型判断。

设置中的「记忆与经验」页面可查看摘要、补充和纠正经验，分别控制经验的读取与生成。后台归纳会消耗模型额度，记忆质量取决于所选模型。

## 轻量存档与迭代命名

首版由 Agent 通过普通文件操作管理迭代，GUI 提供工程文件浏览和存档标记。保留原始素材，在重要修改或尝试不同方案前另存关键成果。无需 Git 或 Git LFS，也不按对话轮次复制整个工程。

以下约定写入 Studio 的内置提示词，工程记忆保存每件作品实际采用的规则。

- 优先沿用创作者指定的命名和已有工程惯例。新作品默认采用三段数字版本号，文件名为 `作品名-主版本.次版本.修订号[-本轮改动].扩展名`。作品名保持稳定，可选后缀只概括本轮主要改动，不累加历次说明。
- 同一轮的工程、试装包和预览图共用文件名主体，例如 `春装-0.2.3-修正肩部权重.blend`、`春装-0.2.3-修正肩部权重.bem` 和 `春装-0.2.3-修正肩部权重.png`。BEM 清单的 `version` 默认写 `0.2.3`，修改说明留在文件名和存档记录中。沿用同一作品的包 ID，BEM 格式版本按实际功能确定。
- 新建迭代存档时核对工程记录和磁盘文件。小改动默认递增修订号，按数值比较各段。若从 `0.2.3` 恢复且同系列已用到 `0.2.5`，下一份保存为 `0.2.6`，并记录它基于 `0.2.3`。保留旧成果，不自动重命名已被引用的文件。

## 提示词与工程上下文

保留 Codex 默认基础指令。Studio 使用独立配置，创建会话时通过 `developerInstructions` 传入 BEM 专用指令并记录模板版本。提示词管理页面支持查看、编辑和恢复内置模板，配置全局、工作区及三种工作模式各自的附加指令，导入和导出预设。

内置提示词引导 Agent 作为终末地 Mod 制作者自主处理常规技术问题，按需使用 Skills、MCP、CLI 或编写脚本。制作时遵循工程命名与存档约定，尽量保留模型细节、纹理质量和可选功能。对可见改动进行多角度检查，记录有效方案与失败原因。交付时说明产物位置、修改内容和未验证事项。

通用创作流程放入 Skills。任务开始或遇到问题时，按需读取工程记忆和相关经验，避免把全部历史塞进上下文。模型和纹理等大文件交给本地工具处理。

## 账号与模型供应商

首次启动提供「使用 ChatGPT 登录」「配置 API 供应商」「稍后配置」。两种接入配置可同时保留，用户可在设置中切换。当前模型旁显示实际使用的账号或供应商。额度耗尽或授权失效时提示用户选择，避免自动切换到其他付费渠道。

### ChatGPT 授权

通过系统浏览器完成 [Sign in with ChatGPT](https://developers.openai.com/siwc/quickstart)。区分账号登录与使用套餐额度的授权，后者取决于用户资格和实际授予的权限。凭据由本机安全存储管理，仅用于对应的 OpenAI 服务。提供授权状态、重新授权和退出登录入口。

### Responses API 供应商

- 支持保存多组配置，包括供应商名称、Base URL、API Key 和自定义请求头。密钥及敏感请求头使用系统凭据存储，不写入工程或导出预设。
- 支持自动获取模型列表和手动添加模型。连接测试分别报告基础请求、工具调用及视觉输入的兼容情况。
- 按模型配置推理强度、上下文窗口、自动压缩阈值、视觉输入和推理摘要。可填写输入与输出 Token 单价，按实际用量估算费用。套餐用量与 API 费用分开展示。

### 模型分工

子代理、视觉分析、记忆提取和记忆整合默认跟随主模型，高级设置允许分别指定模型。图片附件所在轮次优先使用视觉模型。后台记忆请求可能产生费用，实际可用的模型、工具和上下文容量取决于供应商。

## 扩展管理与商店

BEM 制作、转换和校验由 `bem-creator` 调用现有 BEM CLI，纹理处理和原生资源查询优先复用 Skills 与脚本。暂不为这些操作单独开发 MCP。新增 MCP 优先考虑需要连接其他应用、读取实时工程状态或驱动外部工作流的场景。

沿用 Codex 的 MCP、Skills 与插件管理方式。用户可以自行添加、配置和停用扩展，也可以从商店安装组合了 MCP 和 Skills 的插件。保留个人与工作区配置。

商店兼容 [Codex 插件目录](https://developers.openai.com/codex/plugins/build/) 的 `.agents/plugins/marketplace.json`。支持内置推荐源、GitHub 仓库和本地目录。

Studio 自带[推荐目录](config/marketplace.json)。浏览时只读取和缓存元数据，用户选择安装后再获取对应版本的扩展。断网时可浏览缓存和管理已安装项。首版无需单独部署商店服务。

### 首版预装清单

本地开发包包含下面的 17 个 Skills 和两套 MCP。仓库只跟踪自有源码和[固定版本清单](config/skills.json)。`bem-creator` 由 Better Endfield 项目维护，构建时从配套工具包引入。

| 类型 | 选定项目 |
| --- | --- |
| Blender MCP（2） | 社区版 MCP for Blender 默认启用，官方 Blender Lab MCP Server 备用 |
| 自有 Skills（2） | `bem-creator`、`bem-catalog` |
| 第三方 Skills（15） | 从 [EL4CTEO/blender-skills](https://github.com/EL4CTEO/blender-skills) 选取下表所列项目，保留共享脚本和许可声明 |

| 建模环节 | 预装 Skills |
| --- | --- |
| 基础操作与场景 | `blender-core`、`blender-scene-setup` |
| 硬表面、雕刻、拓扑与 UV | `blender-hardsurface-modeling`、`blender-sculpting`、`blender-retopology-uv` |
| 绑骨、服装、表情与动画 | `blender-character-rigging`、`blender-clothing`、`blender-facial-shapekeys`、`blender-animation` |
| 材质、烘焙与风格化渲染 | `blender-pbr-materials`、`blender-texture-baking`、`blender-stylized-npr` |
| 优化、导出与检查 | `blender-game-optimization`、`blender-export-pipelines`、`blender-asset-qa` |

### 商店可选扩展

参考图建模、其他 Blender 专项 Skills、ComfyUI MCP 和 Substance Painter MCP 通过商店按需提供。参考图建模可评估 [RobLe3/cc-blender-skill](https://github.com/RobLe3/cc-blender-skill)，社区版 MCP 操作可评估 [ildargiv/blender-mcp-skill](https://github.com/ildargiv/blender-mcp-skill)。

### 内置 Skill 设计 · bem-catalog

[bem-catalog](skills/bem-catalog/SKILL.md) 说明如何从终末地 VFS 定位和提取模型资源及依赖，后续交给 AnimeStudio 处理。仅提供文字指引。第三方解包工具的来源和分发许可尚未确认，仓库不附带其脚本、源码或二进制文件。

## 运行环境与依赖管理

### Blender 使用本机安装

Studio 不捆绑 Blender，也不单独下载或更新便携版。两套预装 MCP 共用创作者选定的本机 Blender。

- 自动检测常规安装目录和 Steam 库。若发现多个版本，显示版本与路径，允许切换并记住选择。也可手动指定 `blender.exe`。
- 未检测到时提供「选择路径」「前往 [Steam 下载 Blender](https://store.steampowered.com/app/365670/Blender/)」和「重新检测」。安装完成后无需重装 Studio。
- 仅在需要 Blender 的任务中提示配置。已有 BEM 包的检查、打包和成品预览仍可使用。

### 其他依赖

随 Studio 提供 Codex App Server、独立 Python 环境及常用依赖、uv、BEM Tools 和预装扩展。Node.js、Git 与原生预览资源按需获取。AnimeStudio 与 VFS 工具使用本机路径。环境管理页可检测、指定或重置路径。

## 图生模型扩展

Studio 不直接集成各家图生模型 API。创作者可导入 MCP 配置或 Skill，按需接入 Tripo 等服务，也可以直接导入在外部生成的模型。

- Agent 可直接调用 MCP 工具提交参考图、查询进度、取回模型。Skill 可编排这些步骤，也可调用配套脚本或本地工具完成生成。
- 扩展负责服务特有的授权与调用。Studio 负责展示任务状态，将生成结果纳入工程，供预览和 Blender 后续加工。

## 安装、更新与分发

- Windows x64 提供安装版 EXE 和便携版 ZIP，Android 提供按架构打包的 APK。维护者在本地编译、验证和签名，通过 GitHub Releases 发布。
- Windows 主程序、安装器、卸载器及三个 BEM 工具使用 `Better Endfield Next` 自签名证书。Windows 默认不信任该证书，详情见[签名与核对](docs/build.md#windows-代码签名)。Android 使用独立的 Studio 发布签名。
- 在「设置 → 关于与更新」手动检查 GitHub 上的最新正式版。当前版本不自动下载或安装更新。
- Codex 引擎与预装扩展随 Studio 验证后更新。BEM Tools 与 `bem-creator` 保持配套。外部 Blender 由创作者自行维护，Android 完整版中的后台 Blender 随应用更新。

### 许可证

Studio 自有代码使用 [AGPL-3.0-only](LICENSE)。各依赖保留自身许可证。对应版本的源代码见仓库的 [Git 标签](https://github.com/Dr-hydra/BEM-Studio/tags)，构建方法和组件来源见 [Windows 构建说明](docs/build.md) 与 [Android 构建说明](docs/android.md#本地打包)。Windows 随包声明位于 `runtime/notices/` 和各组件目录，Android 可在「设置 → 运行环境 → 组件来源」导出清单。

## Better Endfield 试装与验收

首版不单独开发 Better Endfield MCP。创作者要求试装时，Agent 先核对实际模型包目录和包 ID。简单试装可直接复制已校验的 `.bem`。涉及同 ID 更新、同名冲突或配套面板资源时，优先使用 BE 现有导入流程。创作者在游戏内验收，按需将截图和现象反馈给 Agent 继续修改。

技术参考见 [Codex App Server](https://developers.openai.com/codex/app-server/) 和 [Codex 配置说明](https://developers.openai.com/codex/config-reference/)。
