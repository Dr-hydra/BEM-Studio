# BEM Studio 安卓版使用说明与开发规划

## 目标与边界

Android 首次公开测试，提供 ARM64 手机和 x86_64 模拟器安装包。工程和转换工具保存在设备上，模型推理由你选择的服务提供。对话内容、引用的图片和工具返回结果可能随请求发送给模型服务。

| 安装包 | 适用场景 |
| --- | --- |
| 完整版，文件名以 `-blender.apk` 结尾 | 首次安装默认启用 Blender 5.1.2 后台组件。直接在 Studio 里建模、预览和另存，无需安装外部 Blender。也可以切换到外部插件 |
| 轻量版，文件名以 `-lite.apk` 结尾 | 处理工作区、使用 Codex 和 BEM Tools、查看成品。需要建模时连接另一款 Blender 应用 |

手机一般选择 `arm64`，MuMu 的 x86_64 实例选择 `x86_64`。两种版本使用同一应用 ID。切换安装包前先另存重要场景并备份工作区。保留已配对的外部插件设置，切换方式见「设置 → 运行环境」。

## 创作者流程

1. 新建工程，或通过系统选择器关联已有目录。每个对话属于一个工程。侧栏切换会话，窄屏单独打开文件与预览页。
2. 配置 Responses 服务，选择全托管、协同或规划。切换模型服务时明确告知历史发送对象。保持计划、可见摘要、用量、审批、停止和恢复能力。
3. 直接引用手机上的图片、网格、贴图、ZIP 和 BEM。原始素材保留，工程保存迭代版本。沿用三段版本号与可选修改说明。
4. 使用内置 Blender 时，先在工作区打开要编辑的 `.blend`，或从默认场景开始。需要手工操作外部 Blender 界面时，再切换到外部插件。
5. 由 BEM Tools 处理模型、校验结果并报告具体问题。原生预览和转换解耦。允许直接打开成品、调整外观、查看线框、引用截图、导出与分享。
6. 返回工程后检查上次导出与 Blender 当前文件。中断恢复先读状态，避免重复执行写入、渲染或付费请求。

## 安装和使用

在 [GitHub Releases](https://github.com/Dr-hydra/BEM-Studio/releases/latest) 下载匹配设备的 APK。四个发布包共用 BEM Studio 发布签名。自行编译的 `-dev.apk` 使用调试签名。若提示签名冲突，请先在旧版中把后台场景另存为具名文件，导出并检查每个重要工作区，再卸载调试版和安装发布版。卸载会清除应用内的会话和设置，工程 ZIP 不包含这些数据。

| 想做的事 | 入口与行为 |
| --- | --- |
| 新建工程 | 首页选择「新建工作区」。可选手机上的父目录创建同名文件夹，也可选「仅在应用内新建」 |
| 关联已有工程 | 首页选择「打开工作区 → 选择手机文件夹」。默认补入已有文件，可关闭此选项，稍后再挑选素材。只需导入一次时选「导入独立副本」 |
| 恢复工程 | 选择最近项或「打开工作区 → 本机工作区」。重新选择已关联的同一手机目录也会恢复原工作区 |
| 导入素材 | 输入框的回形针或文件页的导入按钮。文件放入工程的「素材」目录，同名文件保留两份 |
| 连接模型服务 | 在设置中选择账号或兼容 Responses 的供应商。凭据由 Android Keystore 保护。模型请求和计费仍由对应服务处理 |
| 管理工具 | 在「运行环境」查看内置引擎、Python 和 BEM Tools。状态显示安装包内的资源是否已准备，实际启动与服务连接需分别确认 |
| 查看成品 | 在文件页点开 BEM 或单模型 ZIP，选择「检查」或「预览」。单指旋转，双指移动和缩放。预览资源可导入本地目录，默认按 Android 资源读取 |
| 交给 BE | 在检查页选择「在 BE 中打开安装页」。通过只读副本调用 `dev.betterendfield.next` 的安装入口，最终安装由用户确认 |
| 保存到应用外 | 使用文件页的下载或分享按钮，工作区菜单可导出 ZIP。工程 ZIP 包含创作文件，排除内部配置、Git 历史及链接，也不包含账号、聊天数据库和模型服务密钥 |

### 手机目录与同步

Studio 使用应用内工作副本，保留你通过系统选择器授予的文件夹权限。打开工程后，从侧栏或工作区文件面板进入「手机目录与同步」。已有工程也能在这里关联、重新授权、更换或解除目录。解除关联会保留双方文件和对话。

「补入手机新增文件」将手机目录里的新文件复制到 Studio。「写出新增文件到手机」将工作区的新文件写回关联目录。两者都按相对路径跳过同名文件，不传播删除或同名修改。新版本请改用新的文件名，例如 `模型-0.0.2-发型调整.blend`。复制中可以停止，重新操作会跳过已经完成的文件。

**卸载或清除应用数据前，先把需要的后台场景另存为具名文件，再导出工作区。** 内部会话文件和对话不在工作区 ZIP 或手机同步范围内。若 Android 提示签名不同，先保留旧应用和工程。

### 内置后台 Blender

1. 在「设置 → 运行环境 → 工作方式」选择「内置后台」。每个工作区单独保存场景，同一工作区的各个对话共享场景。首次启动可能需要一些时间。
2. 打开工作区文件面板，点底部「后台 Blender」即可读取当前场景、生成预览和另存副本。点某个 `.blend` 可打开它的工作副本，切换前会提示保留当前进度。外部贴图和关联库也要按原相对位置放进工作区。
3. 模型可通过 MCP 调用 `get_scene_info`、`open_blend`、`execute_blender_code`、`get_viewport_screenshot` 和 `save_blend_copy`。执行脚本前请核对参数。后台进程没有窗口或交互式 3D 视图。预览使用 CPU，无法渲染材质时可以返回白模。
4. 成功修改后，Studio 自动保存内部场景。重新打开时读取上一次成功的存档，脚本失败或被系统中断后先核对结果。用于分享和备份的版本请点「另存副本」，程序不会覆盖同名文件。

内置场景和外部 Blender 的活动场景彼此独立。用具名 `.blend` 文件交接，切换工作方式不会自动同步两边的编辑。

### 外部 Blender 配对

1. 自行安装支持 Python 和插件的 Android Blender，例如[社区 ARM64 移植版](https://github.com/Wanderson-Magalhaes/blender_for_android/releases)。请先确认设备可以打开该应用。完整版可在「设置 → 运行环境」选择「外部插件」。
2. Studio 的「设置 → 运行环境」可导出 `bem_studio.py`。编译产物目录中也有一份相同源码。在 Blender 中从磁盘安装这个文件并启用插件。无需额外安装 Python 包。
3. 在 3D 视图侧栏找到「BEM Studio」，点「开始连接」。在 Studio 输入 16 位配对码，点「配对」。连接重启后使用新码。插件只监听 `127.0.0.1:9876`，与其他同端口插件同时启动会冲突。
4. 点「读取场景」核对场景名称和对象数。Android 可能暂停外部应用。若只显示上次快照，不能据此判断修改是否成功。可把外部 Blender 切回前台、使用分屏，或在完整版里用后台工作副本继续。断线后先检查文件和场景，避免重复执行。
5. 需要修改场景时，在 Blender 中单独确认「允许 Python 操作」。这项授权允许配对端使用 Blender 的文件权限，结束时可随时断开。单纯查看场景无需允许 Python。

Android 适配器提供两种连接方式。

| 连接方式 | 可用接口 |
| --- | --- |
| 随包 Studio 插件 | 场景、对象、3D 视口截图、受开关控制的 Python、分片收发文件。使用相同工程 ID 匹配交换目录 |
| 兼容的社区 Blender MCP 插件 | 在 Studio 清除配对码后使用其原有本机协议，提供场景、对象和 Python 接口。社区插件有自己的安全设置，使用前确认这是自己开启的服务 |

部分 [DSH 插件](https://github.com/sixtysevenlf/dsh-blender-plugin) 采用 Blender 主动连接网关的方式。此版本没有实现 DSH 网关协议。使用社区或 Studio 插件时请先关闭其他占用同一端口的服务。

直接打开单个 `.blend` 会给 Blender 一份副本，依赖外部贴图的工程应走配对插件。可让助手先读取场景，再用 `send_project_file` 逐个发送工程文件并保留相对目录。Blender 内运行的脚本通过 `studio_exchange` 取得本工程交换路径。将成果写回该目录，再用 `receive_project_file` 取回 Studio。默认避免覆盖同名文件，传输完成前保留临时文件。交换目录和两个应用的私有工程目录相互独立。

### 当前权限与资源策略

- 规划模式沿用只读配置，不注册外部 MCP。按需和自动审批使用受限工程工具，保留 Codex 原有审批策略。内置工程工具提供列目录、读取和写入文本、执行 BEM CLI。修改与执行类工具设置为请求审批。
- 仅在当前对话显式确认完全访问后才启用通用 shell。切换对话后恢复常规权限。PRoot 提供 Linux 路径兼容，不能提供与桌面命令沙箱相同的隔离。自定义扩展可以在宿主中运行程序，只导入可信来源。
- Studio 对话任务启动前台服务，结束后释放唤醒锁。已结束且空闲约十分钟的引擎会被回收。切到后台会请求保存当前对话，系统杀进程后不自动重放指令。若未授权通知，可从系统最近任务切回应用。
- 移动端预览跨 WebView 分块传输数据，按顺序上传纹理，保留原本的纹理尺寸和格式判断。关闭预览后沿用现有 GPU 资源释放逻辑。设备实际内存峰值待测。

## 本地打包

安装 Node.js、Python、Rust、JDK 21、Android SDK 和 NDK，设置 `ANDROID_HOME` 与 `NDK_HOME`。当前构建机使用 NDK 27.2.12479018，安装了 Android 36、37 平台。先准备含 `tools/CustomModel/android` 的 Better Endfield 源码。两个仓库默认放在同一父目录，也可以使用 `--be` 指定。

```powershell
npm ci
rustup target add aarch64-linux-android x86_64-linux-android
# ARM64 手机完整版和轻量版
python -B -X utf8 scripts/package_android.py --headless
python -B -X utf8 scripts/package_android.py
# x86_64 模拟器完整版和轻量版
python -B -X utf8 scripts/package_android.py --abi x86_64 --headless
python -B -X utf8 scripts/package_android.py --abi x86_64
```

脚本按 Tauri 模板生成 `src-tauri/gen/android`，在构建时合入 `android/` 的 Kotlin、Manifest 和插件。请在源目录改代码。四种安装包共用一个生成工程，需要顺序构建。运行环境使用 Codex Linux 0.171.0、Termux PRoot、Alpine Python 3.14、Zstandard 和命令行组件。原生二进制随 APK 安装，Python 模块、技能和数据来自独立资源包。BEM Tools 的模块和 catalog 沿用 BE 的安卓发布清单。

首次准备需要下载依赖。下载缓存保存在 `build/android-cache`，打包资源按架构和版本分存在 `build/android/package*`。完整版使用 `scripts/android_blender.lock` 列出的 Alpine 软件包。已有依赖时，`--offline` 可阻止运行环境脚本下载文件，Gradle、Cargo 和 npm 仍使用各自缓存。只改前端、Rust 或 Kotlin 时可以使用 `--reuse-runtime`。修改 Python、Skills 或 BEM Tools 后重新准备完整资源包。

上述命令生成调试包。要构建发布包，向当前进程提供 `BEM_STUDIO_ANDROID_KEYSTORE`（密钥库路径）和 `BEM_STUDIO_ANDROID_STORE_PASS`（密钥库密码），并在对应命令后加 `--release`。密钥别名默认为 `bem-studio`，可以用 `BEM_STUDIO_ANDROID_ALIAS` 修改。若密钥密码不同，单独提供 `BEM_STUDIO_ANDROID_KEY_PASS`。签名工具使用 Android SDK Build Tools 的 `apksigner`，核验成功后才输出发布包。密钥库及密码请在仓库外安全保管，更新时沿用原来的签名身份。

生成的安装包和可选外部插件 `bem_studio.py` 位于 `artifacts/`。发布时只上传安装包，用户可在 Studio 内导出插件。应用源码对应仓库同名版本标签。内置 Blender 的版本和 Alpine 包清单见 [android_blender.lock](../scripts/android_blender.lock)，对应 [Blender 源码](https://download.blender.org/source/blender-5.1.2.tar.xz) 和 [Alpine 构建脚本](https://gitlab.alpinelinux.org/alpine/aports/-/tree/3.24-stable/community/blender)。PRoot、Codex 和其他组件的来源可在「运行环境」导出。

## 实现顺序

| 阶段 | 实现 | 完成依据 |
| --- | --- | --- |
| A · 应用壳 | 共用 Tauri、React、Rust、SQLite 和 Three.js；把系统对话框、凭据、浏览器、文件和生命周期移入平台层 | Windows 保持可编译，Android 可打包 |
| B · 工程与成品 | 手机导航、系统选取、受控工作区、压缩包读取、导出、分享 | 创作者能从新工程走到成品预览与交付 |
| C · 本机引擎 | ARM64 与 x86_64 运行环境，Codex App Server、Python、BEM CLI 和随包 Skills，沿用现有 JSON-RPC 适配 | 引擎可握手，能创建和恢复会话，能调用 CLI |
| D · Blender | 内置后台场景、外部插件连接、双向文件交接与 MCP 工具 | 场景可恢复，中文路径和导出文件可回读。断线可区分上次快照和实时结果 |
| E · 长任务 | 前台服务、状态通知、按需唤醒、可中止、空闲释放和中断恢复 | 切出或重建界面后不会重复执行任务，低内存设备可继续使用 |
| F · 联调与分发 | 检查签名、依赖来源、授权和升级保留工程 | 发布页列明已验证的设备及待验证范围 |

## 技术取舍

- [DSH Go](https://github.com/ccch1mneyyy/dsh-go/blob/main/docs/architecture.md) 展示了在手机上承载 Linux 工具和官方 Codex 的路径。复用 Studio 既有 App Server 请求、事件、历史及扩展协议，单独适配启动器。优先让普通创作者免装 Termux、免 Root。运行环境可更新，更新不清理项目、密钥或历史。
- [DSH Go 的手机权限选择](https://github.com/ccch1mneyyy/dsh-go/blob/main/runtime/bridge/dsh-go-bridge/lib/agents/hub.js#L431-L456) 表明 Linux 工作区沙箱不能假定存在。应用私有存储、用户的工具审批和命令隔离是三个不同的边界。绝不把失败的沙箱自动切换到完全访问。清楚展示手机上的实际能力，完全访问需当前会话确认。规划不启动外部 MCP。
- 系统文件选择器用于显式导入和导出。内部路径由宿主验证，应用配置、密钥与历史不作为共享目录。Blender 的 [Android 文件打开方式](https://github.com/Wanderson-Magalhaes/blender_for_android/blob/v5.3.1-android/ANDROID_AI_GUIDE.md#L527) 依赖真实路径，单个 URI 的缓存副本可能丢失相对贴图。因此优先支持成组交接，避免以同名文件覆盖旧成果。
- 调用 Blender 的路径由具体插件协议决定。DSH Go 能运行外部工具，不足以推断某位创作者在用哪一个插件。Studio 先沿用社区版协议。只连接本机，不把 Blender 的执行接口开放到局域网。插件可执行 Python，连接前由创作者主动开启。
- 一个工作区共用一个前台执行器，退出活动任务后回收空闲进程。贴图与几何按需加载，关闭预览释放 GPU 对象。后台服务只负责 Studio 的任务，不能保证系统保留另一款应用。切换 Blender 后优先重新查询状态，禁止重放上次修改。

## 验证范围

- MuMu Android 15 的 x86_64 实例已验证中文工作区、旧目录找回、系统目录授权、重选同一目录、双向补入、跳过同名文件和中止后重试。BEM CLI 样包校验通过，BEM 1.4 合成样包可以显示网格并切换资源。
- 使用本地模拟 Responses 服务，设备内的 Codex App Server 实际调用了工程 MCP 和内置 Blender 5.1.2。在任务期间切回系统桌面，建模和 CPU 预览均能完成。已验证审批拒绝、冷启动恢复、打开和另存中文名 `.blend` 文件。
- MuMu 上的外部图形版 Blender 5.3.1 在 Vulkan 初始化时失败。配套插件使用 ADB 回环转发连接到隔离的桌面 Blender，验证了配对、主线程暂停后的旧快照提示和分片文件往返。实际 Android 图形版仍需在兼容设备上验证。
- 在 x86_64 模拟器上安装 ARM64 包时，系统能转译界面，Linux 工具子进程却可能卡住。首页会显示设备建议的架构，首次调用本机工具时先检查转译是否可用。转译失败时仍可打开工程、查看成品和导出文件。

## 待真机确认

- Android 系统版本、原生库页大小、进程启动、DNS、TLS 和用户配置的模型端点。
- 沙箱不可用时的告知、拒绝审批、规划只读、用户取消、引擎中断以及后台进程回收。
- ARM64 实机上的后台建模、长时间切换应用、外部插件安装、视口截图和外置贴图。
- BEM Tools 生成、校验、预览和交给 BE 的完整过程。大型贴图、低内存和长时间多轮编辑需要真机确认。
