import { useEffect, useState, type ReactNode } from "react"
import {
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  Bookmark,
  BookMarked,
  Box,
  Check,
  CircleAlert,
  File,
  FileArchive,
  FileCode,
  FileImage,
  FileSearch,
  Folder,
  ListTree,
  Paperclip,
  RefreshCw,
  Scan,
  Search,
  ShieldCheck,
  X,
} from "lucide-react"
import type { BemReport, Entry } from "../model"
import { Busy, bytes, displayDate, IconButton, Label, parentDir, type ViewProps } from "./common"

function fileIcon(entry: Entry) {
  if (entry.dir) return Folder
  if (/\.(bem|fbx|blend|obj|pmx|glb|gltf)$/i.test(entry.name)) return Box
  if (/\.(png|webp|bmp|jpe?g|tga|dds)$/i.test(entry.name)) return FileImage
  if (/\.(ini|txt|jsx?|tsx?|json|toml|py|md|xml|sh|yaml|log)$/i.test(entry.name)) return FileCode
  if (/\.(zip|7z|rar|tgz|tar)$/i.test(entry.name)) return FileArchive
  return File
}

function hasReport(entry?: Entry) {
  return !!entry && /\.(bem|zip)$/i.test(entry.name)
}

function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="bs-facts">
      {items.map(([key, value]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>{value !== undefined && value !== "" ? value : "—"}</dd>
        </div>
      ))}
    </dl>
  )
}

function Report({ report }: { report: BemReport }) {
  const validation = report.command === "validate"
  const hasMetadata = report.success || !!report.id || !!report.name
  return (
    <div className="bs-report">
      <div className={`bs-report-result ${report.success ? "ok" : "failed"}`}>
        {report.success ? <Check size={17} /> : <CircleAlert size={17} />}
        <strong>
          {validation ? "包校验" : "包信息读取"}
          {report.success ? "通过" : "未通过"}
        </strong>
      </div>
      {report.issues.length > 0 && (
        <ul className="bs-issues">
          {report.issues.map((issue, i) => {
            const split = issue.indexOf("\n")
            return (
              <li key={i}>
                {split < 1 ? (
                  issue
                ) : (
                  <>
                    {issue.slice(0, split)}
                    <details>
                      <summary>诊断详情</summary>
                      <code style={{ whiteSpace: "pre-wrap" }}>{issue.slice(split + 1)}</code>
                    </details>
                  </>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {hasMetadata && (
        <>
          <Facts
            items={[
              ["作品", report.name],
              ["作者", report.author],
              ["版本", report.version],
              ["包 ID", report.id],
              ["格式", report.format],
              ["目标", report.target],
              ["文件大小", bytes(report.size)],
            ]}
          />
          <Label>CONTENTS</Label>
          <div className="bs-counts">
            {[
              ["网格", report.meshes],
              ["顶点", report.vertices],
              ["纹理", report.textures],
              ["选项", report.options],
              ["参数", report.parameters],
            ].map(([name, value]) => (
              <div key={name}>
                <strong>{value?.toLocaleString()}</strong>
                {name}
              </div>
            ))}
          </div>
        </>
      )}
      <small>检查工具　BEM Tools {report.toolVersion}</small>
      {report.success && <p>游戏中的材质、动作与显示效果仍需实机确认。</p>}
    </div>
  )
}

type Pane = "files" | "preview" | "info"
export function FilePanel({ state, actions }: ViewProps) {
  const { workspace, directory, selected, report, entries, inspecting } = state
  const [pane, setPane] = useState<Pane>("files")
  const [query, setQuery] = useState("")
  const [marks, setMarks] = useState(false)
  useEffect(() => {
    setPane(selected && !selected.dir ? (hasReport(selected) ? "info" : "preview") : "files")
  }, [selected?.path])
  useEffect(() => {
    setQuery("")
    setMarks(false)
  }, [directory])
  const root = workspace?.path || ""
  const rootHere = directory === root || !directory
  const display =
    directory === root || !directory
      ? workspace?.name
      : directory.slice(root.length).replace(/^[\\/]/, "")
  const canPreview = !!state.previewSlot
  const blend = !!selected && /\.blend$/i.test(selected.name)
  const handleOpen = (entry: Entry) => {
    if (entry.dir) void actions.browse(entry.path)
    else {
      actions.selectFile(entry)
      setPane(hasReport(entry) ? "info" : "preview")
    }
  }
  const filtered = entries.filter(
    (item) =>
      (!marks || item.marked || item.dir) &&
      item.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  )
  const visiblePane = selected && !selected.dir ? pane : "files"
  const badge = selected && hasReport(selected) && report && !report.success
  return (
    <aside className="bs-file-panel" aria-label="工作区文件">
      <div className="bs-file-bar">
        {visiblePane !== "files" && (
          <IconButton icon={ArrowLeft} label="返回文件列表" onClick={() => setPane("files")} />
        )}
        <h2 title={visiblePane === "files" ? directory : selected?.path}>
          {visiblePane === "files" ? "工作区文件" : selected?.name}
        </h2>
        {visiblePane === "files" ? (
          <>
            {selected && !selected.dir && (
              <IconButton
                icon={FileSearch}
                label={`查看 ${selected.name}`}
                onClick={() => setPane(hasReport(selected) ? "info" : "preview")}
              />
            )}
            <IconButton
              icon={RefreshCw}
              label="刷新目录"
              onClick={() => void actions.browse(directory || undefined)}
            />
          </>
        ) : (
          selected && (
            <>
              <IconButton
                icon={selected.marked ? BookMarked : Bookmark}
                label={selected.marked ? "取消存档标记" : "标记为存档"}
                onClick={() => actions.mark(selected.path)}
                aria-pressed={selected.marked}
              />
              <IconButton
                icon={Paperclip}
                label="添加到对话"
                onClick={() => void actions.attach([selected.path])}
              />
            </>
          )
        )}
        <IconButton icon={X} label="关闭文件面板" onClick={() => actions.panel(false)} />
      </div>
      {visiblePane === "files" ? (
        <>
          <div className="bs-directory">
            <IconButton
              icon={ArrowUp}
              label="上级目录"
              disabled={rootHere}
              onClick={() => void actions.browse(parentDir(directory) || undefined)}
            />
            <IconButton icon={ListTree} label="工作区根目录" onClick={() => void actions.browse()} />
            <span className="bs-overflow" title={directory || root}>
              {display}
            </span>
            <IconButton
              icon={ArrowUpRight}
              label="在资源管理器中打开"
              onClick={() => actions.reveal(directory || root)}
            />
          </div>
          <div className="bs-file-filter">
            <div className="bs-search">
              <Search size={14} />
              <input
                placeholder="筛选当前目录"
                aria-label="筛选当前目录"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && <IconButton icon={X} label="清除筛选" onClick={() => setQuery("")} />}
            </div>
            <IconButton
              icon={marks ? BookMarked : Bookmark}
              label={marks ? "显示全部文件" : "只显示存档和目录"}
              aria-pressed={marks}
              onClick={() => setMarks(!marks)}
            />
          </div>
          <div className="bs-file-list" key={directory}>
            {filtered.map((entry) => {
              const Glyph = fileIcon(entry)
              return (
                <div
                  className={`bs-file-row ${entry.path === selected?.path ? "selected" : ""}`}
                  key={entry.path}
                >
                  <button className="bs-file-open" onClick={() => handleOpen(entry)} title={entry.path}>
                    <Glyph size={17} />
                    <span>{entry.name}</span>
                    {!entry.dir && <small>{bytes(entry.size)}</small>}
                  </button>
                  {!entry.dir && (
                    <div className={`bs-file-row-tools ${entry.marked ? "marked" : ""}`}>
                      <IconButton
                        icon={Paperclip}
                        label={`引用 ${entry.name}`}
                        onClick={() => void actions.attach([entry.path])}
                      />
                      <IconButton
                        icon={entry.marked ? BookMarked : Bookmark}
                        label={
                          entry.marked ? `取消 ${entry.name} 的存档标记` : `标记 ${entry.name} 为存档`
                        }
                        aria-pressed={entry.marked}
                        onClick={() => actions.mark(entry.path)}
                      />
                    </div>
                  )}
                </div>
              )
            })}
            {!filtered.length && (
              <p className="bs-file-empty">
                {query || marks ? "当前目录没有符合条件的文件。" : "此目录为空。新文件会显示在这里。"}
              </p>
            )}
          </div>
          <div className="bs-file-list-foot">
            <span>{filtered.length.toLocaleString()} 项</span>
            <span>当前目录 / {entries.filter((f) => f.marked).length.toLocaleString()} 个存档</span>
          </div>
        </>
      ) : (
        selected && (
          <>
            <div className="bs-file-tabs">
              <button aria-pressed={visiblePane === "info"} onClick={() => setPane("info")}>
                <FileSearch size={15} />
                {hasReport(selected) ? "检查" : "信息"}
                {badge && <CircleAlert size={13} />}
              </button>
              <button aria-pressed={visiblePane === "preview"} onClick={() => setPane("preview")}>
                <Scan size={15} />
                预览
              </button>
              <IconButton
                label="在资源管理器中查看"
                icon={ArrowUpRight}
                onClick={() => actions.reveal(selected.path)}
              />
            </div>
            {visiblePane === "info" ? (
              <div className="bs-file-info">
                {hasReport(selected) && (
                  <button
                    className="bs-btn bs-black"
                    disabled={inspecting}
                    onClick={() => void actions.validate()}
                  >
                    <ShieldCheck size={16} />
                    校验模型包
                  </button>
                )}
                {inspecting && <Busy>正在读取模型包</Busy>}
                {hasReport(selected) && report && <Report report={report} />}
                {!report && !inspecting && hasReport(selected) && (
                  <p className="bs-file-empty">暂时未取得包信息，请检查 BEM Tools 配置。</p>
                )}
                <Facts
                  items={[
                    ["文件路径", selected.path],
                    ["大小", bytes(selected.size)],
                    ["修改时间", displayDate(selected.modified)],
                    ["存档", selected.marked ? "已标记" : "未标记"],
                  ]}
                />
              </div>
            ) : (
              <div className="bs-file-preview">
                {blend ? (
                  <div className="bs-file-empty">
                    <p>在本机 Blender 中查看和编辑此工程。</p>
                    <div className="bs-actions">
                      <button
                        className="bs-btn bs-black"
                        onClick={() => void actions.openTool("blender", selected.path)}
                      >
                        在 Blender 中打开
                        <ArrowUpRight size={14} />
                      </button>
                      {state.settings.mcp !== "off" &&
                        state.tools.some((t) => t.id === "blender" && t.ready) && (
                          <button
                            className="bs-btn"
                            title="使用独立窗口和临时配置，需要空闲的 9876 端口"
                            onClick={() => void actions.openTool("blender-session", selected.path)}
                          >
                            启动 MCP 会话
                          </button>
                        )}
                    </div>
                  </div>
                ) : canPreview ? (
                  state.previewSlot
                ) : (
                  <p className="bs-file-empty">此文件暂时没有可用的预览。</p>
                )}
              </div>
            )}
          </>
        )
      )}
    </aside>
  )
}
