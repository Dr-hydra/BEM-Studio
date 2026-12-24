---
name: bem-catalog
description: 为 BEM 制作查找终末地原生资源。用于从本地 Windows 游戏 VFS 提取角色、武器或变体的 AssetBundle，核对热更新覆盖与缺失依赖，或将已解包的 .ab 目录交给 AnimeStudio。
---

# bem-catalog

目标是交付 AnimeStudio 可读取的资源目录。已有本次所需的 `.ab` 文件时，直接核对依赖并交接。制作或修改 BEM 包交给 `bem-creator`，无需先重建 BEM catalog。

## 确定当前生效的文件

只读访问游戏目录。用本机已有的 VFS 读取工具查看 `Endfield_Data/StreamingAssets/VFS` 基础层，再看 `Endfield_Data/Persistent/VFS` 热更新层。`.blc` 索引记录虚拟路径及其在 `.chk` 数据块中的位置和长度。按规范化的相对路径合并两层，同一路径优先取热更新记录，其余保留基础记录。清单和资源都从这份合并结果读取。

## 按目标提取

1. 已知 VFS 文件路径时可直接定位。若只有角色或资源名，先取出 `Bundles/Windows/manifest.hgmmap`，用本机的 ResConv 或兼容工具读取清单。
2. 在 `Assets` 中核对完整的 `path`。普通角色的世界模型和详情模型通常分别以 `<角色ID>_postmodel.prefab` 和 `<角色ID>_uimodel.prefab` 结尾。武器、变体和只有单一路径的角色以清单实际条目为准。
3. 用目标的 `bundleIndex` 查找 `Bundles` 中同索引的记录。沿 `dependencies` 和 `directDependencies` 逐层补齐依赖，每个索引只处理一次。用记录的 `name` 在 `Bundles/Windows/` 下定位文件。
4. 提取到工作区内独立目录，保留相对路径。核对预期文件与实际输出，列出缺少的索引、数据块或文件，避免混入旧版本资源。

把包含 `.ab` 的目录交给 AnimeStudio 解析和导出。报告目标路径、清单版本、输出目录和未解决的依赖。缺少本地工具时说明缺少哪一步及可接收的已有输入，不自动下载或分发第三方工具。
