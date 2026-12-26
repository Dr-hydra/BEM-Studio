# Windows 本地编译和打包

## 准备工具

开发机器使用 Windows x64、Visual Studio C++ 构建工具及 Windows SDK、Rust MSVC、Node.js、Python 3.12 或更高版本、Git 和 WebView2。只在本地生成开发构建，不会推送或发布。默认不生成额外的产物哈希。

在仓库根目录运行。前端依赖和 Rust crates 使用锁文件。首次构建需要联网获取依赖和 Tauri 安装器工具。

```powershell
npm ci
python -B -X utf8 scripts/stage_tools.py
python -B -X utf8 scripts/runtime/stage.py
```

- `stage_tools.py` 默认从同级 Better Endfield 开发仓库的 `artifacts/bem-creator-skill/BEM-Tools-dev-win-x64.zip` 取得创作工具。也可用 `--bem` 指定已验证的 Windows 独立工具包。请保留压缩包内的 `BEM-Tools/` 目录。
- 预期 Codex CLI 为 0.171.0。可按用户自行管理的 npm 安装路径准备。通过 `--codex` 指定含有 `bin/codex.exe`、`codex-path/` 和 `codex-resources/` 的原生 vendor 目录。若本地已保存对应版本的许可证，可用 `--license` 指定。不要复制个人登录和配置目录。
- Blender Skills 版本由 [skills.json](../config/skills.json) 固定。脚本从上游 Git 仓库拉取源文件至 `build/blender-skills`。干净的同版本 checkout 可复用。
- Python、uv、两套 Blender MCP 和插件准备方式见 [运行环境](blender-runtime.md)。下载缓存位于 `build/runtime-cache`，可使用 `scripts/runtime/stage.py --offline` 重建。
- `runtime/` 为 Windows 构建暂存区。不要把密钥、游戏文件、模型、项目配置或个人插件放入此目录。Windows 包使用已安装的 Blender。
- 暂存时将 catalog 中旧工作站的绝对资料路径换成相对于 catalog 的路径，未打包的研究输入仅保留原文件名。此操作只改发行副本。Release 编译会将 Rust 诊断路径中的个人目录和工作目录换成短标签。
- 使用 `npm run desktop` 打开开发窗口。仅用 `npm run dev` 时没有 Tauri 主进程，浏览器无法操作本机文件、调用引擎或预览 BEM。

## 验证

```powershell
npm run typecheck
npm test
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo clippy --locked --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --locked --manifest-path crates/studio-bem/Cargo.toml
cargo test --locked --manifest-path crates/studio-engine/Cargo.toml
$env:BEM_STUDIO_CODEX = (Resolve-Path runtime/codex/bin/codex.exe).Path
cargo run --locked --manifest-path crates/studio-engine/Cargo.toml --example smoke
python -B -X utf8 scripts/runtime/smoke.py --codex runtime/codex/bin/codex.exe
```

## 生成安装包和便携版

```powershell
python -B -X utf8 scripts/package_local.py
python -B -X utf8 scripts/check_local.py
```

程序先生成内嵌网页的 Tauri Release，再将运行时、第三方许可和使用说明装配到 ZIP 与 NSIS 安装程序。两份文件输出到 `artifacts/`。只要一种格式可加 `--only portable` 或 `--only setup`。仅在可执行文件与代码一致时用 `--reuse-build` 跳过编译。第二条命令核对文件清单、测试安装程序归档、解压便携包并调用其中的组件检查合成模型。无需登录，不会启动安装向导或实际 Blender 窗口。

默认发布源为 [Dr-hydra/BEM-Studio](https://github.com/Dr-hydra/BEM-Studio/releases)。维护自己的发行版时可在编译前传入环境变量 `BEM_STUDIO_REPOSITORY=owner/repo`，改变检查更新时访问的仓库。仓库不配置云端 CI。

## Windows 代码签名

正式包使用 `Better Endfield Next` 的自签名代码签名证书。证书 SHA-256 指纹为 `B1BF40F1A225DD20A0603DD4CE828C29A102956E178188E899F82602AFC45D96`。这是证书的标识，适用于不同版本的程序。Windows 默认不信任自签名证书，可能提示未知发布者。无需为运行程序更改系统根证书设置。

在已配置 Windows SDK 和发布证书的维护者电脑上，使用以下命令生成签名包。

```powershell
python -B -X utf8 scripts/package_local.py --sign
```

签名脚本从当前用户的个人证书存储区读取证书，按上述指纹匹配有效的签名身份。使用自己的证书构建时可通过 `BEM_STUDIO_SIGNER_SHA256` 指定证书指纹。找不到匹配证书时，签名构建会报错。普通本地开发可省略 `--sign`。

脚本为便携版主程序、安装版主程序、NSIS 安装器和卸载器，以及 BEM Converter、BEM Tools、BEM Compose 应用 SHA-256 Authenticode 签名。安装版在 Tauri 写入包类型后、NSIS 收入主程序前完成签名。第三方运行时保留原样，脚本不导出私钥。

## 版本源码和第三方组件

从 [Git 标签](https://github.com/Dr-hydra/BEM-Studio/tags) 选择对应版本即可获取 Studio 源码、锁文件和构建脚本。自 0.2.0 起，Release 附件仅提供软件包。

- Windows 版继续使用 BEM Tools 1.7.5。其源码以 [Better Endfield v4.4.0](https://github.com/Dr-hydra/Better-Endfield/tree/v4.4.0) 为基础，另有 [0.1.0 归档中的工具源码补充](https://github.com/Dr-hydra/BEM-Studio/releases/download/v0.1.0/BEM-Studio-0.1.0-source.zip)。按其中 `BEM-Tools-source/` 的说明覆盖同名文件，使用 `scripts/BuildBemTools.ps1` 构建。也可直接将本版便携包中的 `runtime/bem-tools` 目录作为 `BEM-Tools/` 根目录打成 ZIP 传给 `stage_tools.py --bem`。
- [Codex 0.171.0](https://github.com/openai/codex/tree/rust-v0.171.0)、[7-Zip 26.03](https://github.com/ip7z/7zip/tree/26.03) 和 [uv 0.14.0](https://github.com/astral-sh/uv/tree/0.14.0) 使用各自的发行版本。Blender MCP 服务和插件随包提供 Python 源文件。Blender Skills 的上游版本记录在 [skills.json](../config/skills.json)。
- Rust、前端和 Python 依赖的版本分别由 Cargo.lock、package-lock.json 和 [requirements-win64.txt](../scripts/runtime/requirements-win64.txt) 记录。各组件许可证见 `runtime/notices` 及随包组件目录。
