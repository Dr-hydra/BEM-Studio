# Codex 引擎接入

Studio 通过 `crates/studio-engine` 启动原生 Codex App Server。桌面宿主负责凭据存储、工作区授权、提示词、模型和界面。引擎负责标准输入输出上的 JSON-RPC 收发、独立环境、请求关联和进程回收。

## 本地验证

在仓库根目录运行以下命令。最后一条需要能启动 Codex 原生程序，Windows 包还要保留配套的沙箱组件。可用 `BEM_STUDIO_CODEX` 指向确切的可执行文件。

```powershell
cargo test --locked --manifest-path crates/studio-engine/Cargo.toml
cargo clippy --locked --manifest-path crates/studio-engine/Cargo.toml --all-targets -- -D warnings
cargo run --locked --manifest-path crates/studio-engine/Cargo.toml --example smoke
```

示例在 Windows x64 与 Codex 0.171.0 上使用真实 App Server、临时中文工作区、模拟 MCP 和回环地址上的模拟 Responses 服务。它检查首轮工具发现、MCP 延迟与失败、Skill 发现、第三方服务请求头、凭据隔离、沙箱命令读写、拒绝审批、流式文本、Token 计量、重启后恢复和中断。示例不登录、不调用付费模型，不需要 Blender 或游戏。

## 宿主接入

1. 在程序入口第一行调用 `studio_engine::run_mcp_child_if_requested()`。仅为带私密环境变量的 stdio MCP 启动独立子进程。该分支在 Tauri 和单实例检测之前返回，标准输出留给 MCP。
2. 用 `EngineConfig::new(executable, home, cwd)` 传绝对路径。推荐应用目录外的稳定用户数据位置作为独立 `CODEX_HOME`，多个工作区共享同一个 Studio 目录。不要把它放进模型工程、系统临时目录或用户原有 Codex 目录。Windows 保留原生包的 `bin/`、`codex-path/` 和 `codex-resources/` 相对结构。路径发现优先显式环境变量、随包资源、npm 原生安装，再检查 PATH。
3. `config.config` 为可信后端构造的 JSON 对象，经 TOML 转换传入 Codex 命令行。只写非敏感配置。将模型密钥与请求头交给 `Provider`。按服务器 ID 写入 `config.mcp_env`，stdio 对应环境变量，HTTP 对应请求头。通过 `config.env` 仅传非敏感工具链路径等。切换服务商或更改凭据后重新启动进程。
4. 在阻塞工作线程上调用 `Engine::start(config, events)`。它等待初始化确认并核对服务端报告的数据目录。每个引擎可克隆，可并发调用。不要在持有应用全局锁期间等待 RPC。调用 `shutdown()` 会影响全部克隆，最后一个克隆释放时也会停止进程。
5. 在创建或恢复会话前用 `skills/extraRoots/set` 设置 `extraRoots` 数组。每个元素为包含多个 Skill 子目录的绝对路径。用 `skills/list` 传 `cwds` 和 `forceReload` 核对。进程重启后重新设置。Studio 额外禁用用户主目录 `.agents/skills` 下的独立 Skill，避免自动加载日常开发配置。

## 会话和审批

创建、恢复和分支会话时，通过 `protocol::thread_params` 显式声明沙箱、审批策略和审查方。工作模式与权限分开处理，规划的只读约束优先。

| 对话选择 | `sandbox` | `approvalPolicy` | `approvalsReviewer` |
| --- | --- | --- | --- |
| 按需审批 | `workspace-write` | `on-request` | `user` |
| 自动审批 | `workspace-write` | `on-request` | `auto_review` |
| 完全访问 | `danger-full-access` | `never` | `user` |
| 规划模式 | `read-only` | `never` | `user` |

自动审批通过 [Codex 的审批机制](https://learn.chatgpt.com/docs/agent-approvals-security)处理。界面接收 `item/autoApprovalReview/started` 和 `item/autoApprovalReview/completed`，记录审查结果和未获批准的原因。审查可能产生额外的模型请求。拒绝、超时或模型格式不兼容时，Studio 不代替用户放行。完全访问不写入持久化设置，也不会传给分支或另一个对话。

新引擎首次发消息时，宿主用 `Engine::wait_for_mcp` 按线程核对各服务器的启动事件。所有服务器共享 8 秒的等待时间。未上报事件的旧引擎可通过工具列表核对。失败或超时只提示未就绪的服务器，不阻塞其余工具和正常对话。规划模式不注册 MCP，也不会产生这段等待。

| 操作 | 宿主调用 |
| --- | --- |
| 创建 | `thread/start` 使用 `protocol::thread_params`。保存返回的 `thread.id`，关联原工作区 |
| 恢复 | `thread/resume` 传原工作区参数与 `threadId`。通过 `thread/turns/list` 分页恢复历史 |
| 开始 | `turn/start` 使用 `protocol::turn_params`，返回确认后继续接收事件。可另加 `effort`、`summary` |
| 中途补充 | `turn/steer` 带 `expectedTurnId`，避免补充内容误入下一轮 |
| 中断 | `turn/interrupt` 带 `threadId` 与 `turnId`，以 `turn/completed` 报告的状态为准 |
| 主动压缩 | `thread/compact/start` 带 `threadId`，进度由服务端事件驱动 |

事件是有序的协议对象。按 `threadId`、`turnId` 和 `itemId` 合并增量。仅展示可见回复、推理摘要与经过脱敏的工具信息。服务端请求同时包含 `id` 和 `method`，响应时保留 ID 的字符串或数字类型。用 `pending_method` 核实请求，用 `protocol::approval` 构造一次性确认或拒绝。表单、用户选择、额外文件权限分别处理。未支持的请求显式 `reject`，不要悬挂等待或默认授权。

意外退出产生 `studio/exit`，未完成的本地 RPC 返回错误。默认 90 秒超时只作用于应答，长任务可继续发事件。超时不代表操作未执行，恢复会话后先核实状态，避免重复提交或重复计费。

## 权限和登录

- App Server 具有读文件、执行命令和修改配置等接口。宿主只向 WebView 暴露业务方法，不接受前端提供的任意 RPC 名称、参数或凭据转发规则。能改动 Blender 的 MCP 不受文件沙箱自动约束，规划模式会停用这些扩展。
- Windows 优先使用 MXC，保留旧版非提权沙箱作为兼容选项。本机曾出现旧版报告就绪却无法写工作区的情况，需以实际读写为准。遇到限制时提示用户处理，不自动请求提权或切换无限制模式。
- `Provider::new(base_url, api_key)` 使用 Responses 协议。凭据通过服务端私有环境变量传递，命令行只含 变量名，沙箱命令排除这些变量。不要把密钥写入 MCP 参数、URL 或日志。MCP 是可执行程序，只启用可信扩展。
- Studio 的 ChatGPT 入口遵循 [Sign in with ChatGPT 的 App Server 接入约定](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server)。宿主负责授权和刷新，仅把有效访问令牌交给指向 `https://api.openai.com/v1` 的 `Provider`。令牌更新后重启引擎并恢复原会话。套餐调用取决于实际授权和账户资格。没有令牌时不借用本机其他 Codex 会话的凭据。
- 独立使用该 crate 时，`provider: None` 可选择 Codex 托管授权与系统凭据存储。此情况下宿主可调用 `account/login/start`，类型 `chatgpt`，由系统浏览器打开授权地址。通过 `account/login/completed` 和 `account/read` 核实登录结果。取消用 `account/login/cancel`，退出用 `account/logout`。

协议依据见 [Codex App Server](https://developers.openai.com/codex/app-server/)、[配置参考](https://developers.openai.com/codex/config-reference/)、[Windows 沙箱](https://learn.chatgpt.com/docs/windows/windows-sandbox) 和 [Sign in with ChatGPT](https://developers.openai.com/siwc/quickstart)。更换 Codex 版本前重新生成协议 schema 并跑本地验证。
