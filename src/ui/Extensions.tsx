import { useState } from "react"
import { android } from "../mobile"
import { ArrowUpRight, Download, FolderOpen, Plug, Plus, RefreshCw, Search, Trash2, X } from "lucide-react"
import type { Extension } from "../model"
import { Confirm, IconButton, Modal, Select, Switch, type ViewProps } from "./common"

function ImportDialog({
  props,
  close,
  initial,
}: {
  props: ViewProps
  close: () => void
  initial: "skill" | "mcp"
}) {
  const { state, actions } = props
  const [type, setType] = useState(initial)
  const [scope, setScope] = useState<"global" | "workspace">("global")
  const [input, setInput] = useState("")
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  return (
    <Modal title="添加扩展" subheading="Add extension" close={close} large>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          setPending(true)
          setError("")
          try {
            const ok = await actions.importExtension(type, scope, type === "mcp" ? input.trim() : undefined)
            if (ok) close()
          } catch (e) {
            setError(String(e))
          } finally {
            setPending(false)
          }
        }}
      >
        <div className="bs-modal-body">
          <div className="bs-line">
            <strong>扩展类型</strong>
            <Select label="扩展类型" value={type} options={{ skill: "Skill", mcp: "MCP" }} change={setType} />
          </div>
          <div className="bs-line">
            <div>
              <strong>可用范围</strong>
              {!state.workspace && <p>打开工作区后可以只为当前工程添加。</p>}
            </div>
            <Select
              label="可用范围"
              value={scope}
              disabled={!state.workspace}
              options={{ global: "所有工作区", workspace: "仅当前工作区" }}
              change={setScope}
            />
          </div>
          {type === "mcp" ? (
            <label className="bs-form-field">
              MCP 服务配置 / JSON 或 TOML
              <textarea
                rows={7}
                autoCapitalize="off"
                spellCheck={false}
                placeholder={'{"mcpServers": {"名称": {"command": "程序路径", "args": []}}}'}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                required
              />
            </label>
          ) : (
            <p className="bs-plain-text">选择扩展目录中的 SKILL.md，或选择含有该文件的 ZIP 压缩包。</p>
          )}
          <p className="bs-footnote">扩展可以调用本机程序。请检查来源和配置，不要直接粘贴敏感凭据。</p>
          {(error || state.toast?.error) && (
            <p className="bs-inline-note" role="status">
              {error || state.toast?.message}
            </p>
          )}
        </div>
        <div className="bs-actions bs-modal-foot">
          <button type="button" className="bs-btn" onClick={close}>
            取消
          </button>
          <button className="bs-btn bs-black" disabled={pending || (type === "mcp" && !input.trim())}>
            {pending ? "正在添加" : type === "mcp" ? "添加服务" : "选择文件"}
          </button>
        </div>
      </form>
    </Modal>
  )
}

function MarketSources({ state, actions }: ViewProps) {
  const [text, setText] = useState("")
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState("")
  const [remove, setRemove] = useState("")
  async function manage(op: Parameters<typeof actions.market>[0], value?: string) {
    setPending(op)
    try {
      await actions.market(op, value)
      if (op === "add") setText("")
    } catch (e) {
      actions.notify(String(e), true)
    } finally {
      setPending("")
    }
  }
  return (
    <section className="bs-store-fold">
      <div className="bs-plain-line">
        <button className="bs-link" aria-expanded={open} onClick={() => setOpen((x) => !x)}>
          {open ? "收起来源" : "管理来源"} / {state.sources.length} 个自定义源
        </button>
        <button className="bs-link" disabled={!!pending} onClick={() => void manage("refresh")}>
          <RefreshCw size={14} />
          {pending === "refresh" ? "刷新中" : "刷新目录"}
        </button>
      </div>
      {open && (
        <>
          <p className="bs-footnote">支持 GitHub 仓库和本地插件目录。刷新只更新扩展清单。</p>
          {state.sources.map((source) => (
            <div key={source} className="bs-setting-source">
              <span>{source}</span>
              <IconButton
                disabled={!!pending}
                label={`移除来源 ${source}`}
                icon={Trash2}
                onClick={() => setRemove(source)}
              />
            </div>
          ))}
          <form
            className="bs-setting-action"
            onSubmit={(e) => {
              e.preventDefault()
              if (text.trim()) void manage("add", text.trim())
            }}
          >
            <input
              aria-label="GitHub 仓库"
              placeholder="owner/repo"
              spellCheck={false}
              value={text}
              onChange={(e) => setText(e.target.value)}
            />
            <button className="bs-btn bs-black" disabled={!!pending || !text.trim()}>
              {pending === "add" ? "添加中" : "添加仓库"}
            </button>
            <button
              className="bs-btn"
              type="button"
              disabled={!!pending}
              onClick={() => void manage("local")}
            >
              <FolderOpen size={14} />
              选择本地目录
            </button>
          </form>
        </>
      )}
      {remove && (
        <Confirm
          title="移除扩展来源？"
          body={remove}
          danger
          verb="移除"
          cancel={() => setRemove("")}
          confirm={() => {
            setRemove("")
            void manage("remove", remove)
          }}
        />
      )}
    </section>
  )
}

function ExtensionMetadata({ item }: { item: Extension }) {
  return (
    <>
      {item.version && (
        <div>
          <dt>版本</dt>
          <dd>{item.version}</dd>
        </div>
      )}
      {item.license && (
        <div>
          <dt>许可证</dt>
          <dd>{item.license}</dd>
        </div>
      )}
      {!!item.dependencies?.length && (
        <div>
          <dt>运行依赖</dt>
          <dd>{item.dependencies.join("、")}</dd>
        </div>
      )}
    </>
  )
}
function InstallDialog({ item, props, close }: { item: Extension; props: ViewProps; close: () => void }) {
  const { state, actions } = props
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  async function install() {
    setPending(true)
    setError("")
    try {
      if (await actions.installExtension(item.id)) close()
      else setError("安装未完成，请检查扩展来源和网络。")
    } catch (e) {
      setError(String(e))
    } finally {
      setPending(false)
    }
  }
  return (
    <Modal
      title={item.name}
      subheading="Install extension"
      close={() => {
        if (!pending) close()
      }}
    >
      <div className="bs-modal-body">
        <div className="bs-install-info">
          <span>{item.origin}</span>
          <p>{item.description}</p>
        </div>
        <dl className="bs-facts">
          <ExtensionMetadata item={item} />
        </dl>
        {item.url && (
          <button className="bs-link" onClick={() => actions.external(item.url!)}>
            查看来源
            <ArrowUpRight size={14} />
          </button>
        )}
        <p className="bs-footnote">扩展可能运行本机程序。请确认你信任此来源。</p>
        {(error || state.toast?.error) && (
          <p className="bs-inline-note" role="alert">
            {error || state.toast?.message}
          </p>
        )}
      </div>
      <div className="bs-actions bs-modal-foot">
        <button disabled={pending} className="bs-btn" onClick={close}>
          取消
        </button>
        <button className="bs-btn bs-black" disabled={pending} onClick={() => void install()}>
          {pending ? "安装中" : "确认安装"}
        </button>
      </div>
    </Modal>
  )
}
export function Extensions(props: ViewProps) {
  const { state, actions } = props
  const [tab, setTab] = useState<"all" | "mcp" | "skill" | "store">("all")
  const [query, setQuery] = useState("")
  const [add, setAdd] = useState(false)
  const [remove, setRemove] = useState<Extension>()
  const [install, setInstall] = useState<Extension>()
  const [details, setDetails] = useState<Extension>()
  const available = state.extensions.filter((e) => e.installed)
  const byTab = {
    all: available,
    mcp: available.filter((e) => e.kind === "mcp"),
    skill: available.filter((e) => e.kind === "skill"),
    store: state.extensions.filter((e) => !e.installed),
  }
  const categories = { all: "已安装", mcp: "MCP", skill: "Skills", store: "商店" }
  const matching = byTab[tab].filter((e) =>
    [e.name, e.description, e.origin]
      .join(" ")
      .toLocaleLowerCase()
      .includes(query.trim().toLocaleLowerCase()),
  )
  return (
    <>
      <div className="bs-library-tools">
        <div className="bs-search">
          <Search size={17} />
          <input
            type="search"
            placeholder="按名称、来源或描述搜索"
            aria-label="搜索扩展"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && <IconButton label="清除搜索" icon={X} onClick={() => setQuery("")} />}
        </div>
        <button className="bs-btn bs-black" disabled={state.busy} onClick={() => setAdd(true)}>
          <Plus size={16} />
          添加扩展
        </button>
      </div>
      <div className="bs-tabs">
        {(Object.keys(categories) as (keyof typeof categories)[]).map((k) => (
          <button key={k} aria-pressed={tab === k} onClick={() => setTab(k)}>
            {categories[k]} <span>{byTab[k].length}</span>
          </button>
        ))}
      </div>
      {tab === "store" && <MarketSources {...props} />}
      {tab === "mcp" && (
        <div className="bs-line bs-mcp-select">
          <div>
            <strong>Blender MCP</strong>
            <p>
              {android
                ? "在「运行环境」中设置工作方式。内置后台可以独立建模，外部插件通过本机 9876 端口连接。"
                : "两个服务共用本机 9876 端口，切换前请退出原会话。"}
              {state.settings.mcp === "official" && "官方版启动时需单独允许本次进程联网。"}
            </p>
          </div>
          <Select
            label="当前 Blender MCP"
            value={state.settings.mcp}
            options={
              android
                ? ({ community: "启用", off: "停用" } as Record<string, string>)
                : { community: "社区版", official: "官方版", off: "停用" }
            }
            disabled={state.busy}
            change={(mcp) =>
              actions.toggleExtension(`blender-${mcp === "off" ? state.settings.mcp : mcp}`, mcp !== "off")
            }
          />
          <button className="bs-link" onClick={() => void actions.openTool("blender-addon")}>
            {android ? "导出外部插件" : "插件目录"}
          </button>
        </div>
      )}
      <div className="bs-library-list">
        {matching.map((item, i) => (
          <div className="bs-extension" key={item.id}>
            <span className="bs-index">{String(i + 1).padStart(2, "0")}</span>
            <button className="bs-extension-main" onClick={() => setDetails(item)} title="扩展详情">
              <span className="bs-extension-info">
                <b>{item.name}</b>
                <span className="bs-type">{item.kind.toUpperCase()}</span>
              </span>
              <p>{item.description}</p>
              <small>
                {[item.origin, item.version, item.license, item.scope === "workspace" ? "当前工作区" : ""]
                  .filter(Boolean)
                  .join(" / ")}
              </small>
            </button>
            <div className="bs-actions">
              {item.custom && (
                <IconButton
                  icon={Trash2}
                  label={`移除 ${item.name}`}
                  disabled={state.busy}
                  onClick={() => setRemove(item)}
                />
              )}
              {item.installed ? (
                <Switch
                  label={`启用 ${item.name}`}
                  on={item.enabled}
                  disabled={state.busy}
                  change={(enabled) => actions.toggleExtension(item.id, enabled)}
                />
              ) : item.installable ? (
                <button className="bs-btn bs-black" disabled={state.busy} onClick={() => setInstall(item)}>
                  <Download size={14} />
                  安装
                </button>
              ) : (
                item.url && (
                  <button className="bs-btn" onClick={() => actions.external(item.url!)}>
                    查看来源
                    <ArrowUpRight size={14} />
                  </button>
                )
              )}
            </div>
          </div>
        ))}
        {!matching.length && (
          <p className="bs-setting-empty">
            <Plug size={21} />
            {query
              ? "没有与当前搜索匹配的扩展。"
              : tab === "store"
                ? "当前没有可用的推荐源，可从本地添加扩展。"
                : "还没有安装此类扩展。"}
          </p>
        )}
      </div>
      {add && (
        <ImportDialog props={props} initial={tab === "mcp" ? "mcp" : "skill"} close={() => setAdd(false)} />
      )}
      {install && <InstallDialog item={install} props={props} close={() => setInstall(undefined)} />}
      {remove && (
        <Confirm
          danger
          title="移除扩展？"
          body={`将移除「${remove.name}」。后续对话将无法再使用此扩展。`}
          verb="移除"
          cancel={() => setRemove(undefined)}
          confirm={() => {
            actions.removeExtension(remove.id)
            setRemove(undefined)
          }}
        />
      )}
      {details && (
        <Modal title={details.name} subheading={details.kind} close={() => setDetails(undefined)}>
          <div className="bs-modal-body">
            <p>{details.description}</p>
            <dl className="bs-facts">
              <div>
                <dt>来源</dt>
                <dd>{details.origin}</dd>
              </div>
              <ExtensionMetadata item={details} />
              <div>
                <dt>状态</dt>
                <dd>{details.installed ? (details.enabled ? "已启用" : "已停用") : "未安装"}</dd>
              </div>
              {details.installed && (
                <div>
                  <dt>可用范围</dt>
                  <dd>{details.scope === "workspace" ? "当前工作区" : "所有工作区"}</dd>
                </div>
              )}
              {details.path && (
                <div>
                  <dt>位置</dt>
                  <dd>{details.path}</dd>
                </div>
              )}
            </dl>
          </div>
          <div className="bs-modal-foot bs-actions">
            {details.url && (
              <button className="bs-btn" onClick={() => actions.external(details.url!)}>
                查看来源
                <ArrowUpRight size={14} />
              </button>
            )}
            {details.path && (
              <button className="bs-btn" onClick={() => actions.reveal(details.path!)}>
                <FolderOpen size={15} />
                查看位置
              </button>
            )}
            <button className="bs-btn bs-black" onClick={() => setDetails(undefined)}>
              关闭
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
