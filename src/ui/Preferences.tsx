import { useState, type ReactNode } from "react"
import {
  ArrowUpRight,
  Blocks,
  Brain,
  Check,
  CircleUserRound,
  Download,
  FileText,
  FolderOpen,
  Info,
  MonitorCog,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Upload,
  type LucideIcon,
} from "lucide-react"
import { version } from "../../package.json"
import { Mark } from "./Artwork"
import { android } from "../mobile"
import { MobileEnvironment } from "./MobileEnvironment"
import type { Prompts, StudioProps } from "../model"
import {
  Busy,
  Confirm,
  details,
  efforts,
  IconButton,
  Label,
  Line,
  modes,
  sectionNames,
  Select,
  summaries,
  Switch,
  useUnsaved,
  type Section,
  type ViewProps,
} from "./common"
import { Accounts } from "./Accounts"
import { Extensions } from "./Extensions"

const labels: Record<Section, [string, LucideIcon]> = {
  account: ["Account & providers", CircleUserRound],
  model: ["Models & conversations", SlidersHorizontal],
  tools: ["Environment", MonitorCog],
  prompts: ["Prompts", FileText],
  memory: ["Memory", Brain],
  extensions: ["Extensions", Blocks],
  about: ["About & updates", Info],
}
const roleLabels = {
  agent: ["子代理", "分配给子任务的模型。"],
  vision: ["视觉分析", "收到图片的那一轮优先使用此模型，后续纯文字对话回到主模型。"],
  extract: ["经验提取", "从符合条件的历史对话中提取经验。"],
  consolidate: ["经验整合", "整理和更新跨工作区经验。"],
} as const
function ModelSettings({ state, actions }: StudioProps) {
  const s = state.settings
  const options = Object.fromEntries([
    ...(s.provider === "chatgpt" || !s.model ? [["", "使用服务默认值"]] : []),
    ...Array.from(new Set([s.model, ...state.allModels]))
      .filter(Boolean)
      .map((name) => [name, name]),
  ])
  const roleOptions = Object.fromEntries([
    ["", "跟随主模型"],
    ...Array.from(new Set([...Object.values(s.roles), ...state.allModels]))
      .filter(Boolean)
      .map((name) => [name, name]),
  ])
  return (
    <>
      <section className="bs-settings-group">
        <div className="bs-section-top">
          <h3>对话偏好</h3>
        </div>
        <Line title="主模型">
          <Select
            label="主模型"
            options={options}
            value={s.model}
            change={(model) => actions.patch({ model })}
          />
        </Line>
        <Line title="工作模式" hint="规划模式只读。需要修改文件时，请切换到制作模式。">
          <Select
            label="工作模式"
            value={s.mode}
            options={modes}
            disabled={state.busy}
            change={(mode) => actions.patch({ mode })}
          />
        </Line>
        <Line
          title="新对话默认审批"
          hint={
            android
              ? "按需或自动审批使用工程工具。通用命令仅在本次对话确认完全访问后启用。自动审批可能产生额外费用。"
              : "默认按需审批。自动审批可能产生额外的模型请求和费用。规划模式只读，完全访问仅能在当前对话中开启。"
          }
        >
          <Select
            label="新对话默认审批"
            value={s.defaultAccess}
            options={{ ask: "按需审批", auto: "自动审批" }}
            disabled={state.busy}
            change={(defaultAccess) => actions.patch({ defaultAccess })}
          />
        </Line>
        <Line title="推理强度">
          <Select
            label="推理强度"
            options={efforts}
            value={s.effort}
            change={(effort) => actions.patch({ effort })}
          />
        </Line>
        <Line title="推理摘要" hint="只显示模型服务实际返回的摘要。">
          <Select
            label="推理摘要"
            options={summaries}
            value={s.summary}
            change={(summary) => actions.patch({ summary })}
          />
        </Line>
        <Line title="执行过程显示" hint="标准视图会折叠摘要和工具详情。">
          <Select
            label="执行过程显示"
            options={details}
            value={s.detail}
            change={(detail) => actions.patch({ detail })}
          />
        </Line>
      </section>
      <section className="bs-settings-group">
        <div className="bs-section-top">
          <h3>持续工作</h3>
        </div>
        <Line title="启用持续工作" hint="允许多轮检查和改进。时间或用量达到预算后结束迭代。">
          <Switch
            label="启用持续工作"
            on={s.persistent}
            change={(persistent) => actions.patch({ persistent })}
          />
        </Line>
        <div className="bs-numeric-settings">
          {(
            [
              ["budgetMinutes", "时间预算 / 分钟"],
              ["budgetTokens", "用量预算 / Tokens"],
            ] as const
          ).map(([id, label]) => (
            <label key={id}>
              {label}
              <input
                type="number"
                min={0}
                step={1}
                placeholder="不限制"
                value={s[id] || ""}
                onChange={(e) => actions.patch({ [id]: Math.max(0, Math.trunc(Number(e.target.value))) })}
              />
            </label>
          ))}
        </div>
        <p className="bs-footnote">留空或填 0 表示不设预算。每轮结束后核对用量，实际消耗可能超过预算。</p>
      </section>
      <section className="bs-settings-group">
        <div className="bs-section-top">
          <h3>模型分工</h3>
        </div>
        {(Object.keys(roleLabels) as (keyof typeof roleLabels)[]).map((key) => (
          <Line key={key} title={roleLabels[key][0]} hint={roleLabels[key][1]}>
            <Select
              label={roleLabels[key][0]}
              options={roleOptions}
              value={s.roles[key]}
              change={(value) => actions.patch({ roles: { ...s.roles, [key]: value } })}
            />
          </Line>
        ))}
      </section>
    </>
  )
}

function Environment({ state, actions }: StudioProps) {
  const [pending, setPending] = useState(false)
  const overrides = state.settings.overrides
  return (
    <section className="bs-settings-group">
      <div className="bs-section-top">
        <h3>本机工具</h3>
        <button
          className="bs-btn bs-black"
          disabled={pending}
          onClick={async () => {
            setPending(true)
            try {
              await actions.refresh()
            } finally {
              setPending(false)
            }
          }}
        >
          {pending ? (
            <Busy>检查中</Busy>
          ) : (
            <>
              <RefreshCw size={15} />
              重新检测
            </>
          )}
        </button>
      </div>
      {state.tools.map((tool) => (
        <div className="bs-tool" key={tool.id}>
          <div className="bs-tool-summary">
            <div>
              <div className="bs-tool-title">
                <strong>{tool.name}</strong>
                <span className={`bs-tag ${tool.ready ? "" : "idle"}`}>
                  {tool.ready && <Check size={12} />}
                  {tool.status}
                </span>
              </div>
              {tool.path && (
                <p className="bs-real-path" title={tool.path}>
                  {tool.path}
                </p>
              )}
            </div>
            <div className="bs-actions">
              {tool.ready && (
                <button className="bs-link" onClick={() => void actions.openTool(tool.id)}>
                  {["blender", "animestudio"].includes(tool.id) ? "启动" : "查看位置"}
                  <ArrowUpRight size={14} />
                </button>
              )}
              {!tool.ready && tool.url && (
                <button className="bs-link" onClick={() => actions.external(tool.url!)}>
                  {tool.id === "blender" ? "前往 Steam" : "获取"}
                  <ArrowUpRight size={14} />
                </button>
              )}
              {tool.selectable && (
                <button
                  className="bs-btn"
                  disabled={state.busy}
                  onClick={() => void actions.selectTool(tool.id)}
                >
                  <FolderOpen size={14} />
                  {["preview", "vfs"].includes(tool.id) ? "选择目录" : "选择路径"}
                </button>
              )}
              {overrides[tool.id] && (
                <IconButton
                  label={`清除 ${tool.name} 自定义路径`}
                  icon={RotateCcw}
                  disabled={state.busy}
                  onClick={() => {
                    const next = { ...overrides }
                    delete next[tool.id]
                    actions.patch({ overrides: next })
                  }}
                />
              )}
            </div>
          </div>
          {tool.id === "blender" && tool.ready && (
            <div className="bs-tool-extra">
              {tool.choices && tool.choices.length > 1 && (
                <Select
                  label="选择 Blender 安装位置"
                  options={Object.fromEntries([tool.path, ...tool.choices].map((path) => [path, path]))}
                  value={tool.path}
                  disabled={state.busy}
                  change={(path) => actions.patch({ overrides: { ...overrides, blender: path } })}
                />
              )}
              {state.settings.mcp !== "off" && (
                <button
                  className="bs-btn"
                  title="以临时配置打开独立 Blender 窗口，需要空闲的 9876 端口"
                  onClick={() => void actions.openTool("blender-session")}
                >
                  启动 MCP 会话
                </button>
              )}
              <button className="bs-link" onClick={() => void actions.openTool("blender-addon")}>
                打开 Blender 插件目录
                <ArrowUpRight size={14} />
              </button>
              {state.settings.mcp !== "off" && (
                <small>
                  {state.settings.mcp === "official"
                    ? "官方版需要本次 Blender 进程的联网许可，启动前会询问。插件仅监听本机 9876 端口。"
                    : "独立窗口使用临时配置，请确保本机 9876 端口空闲。"}
                </small>
              )}
            </div>
          )}
          {tool.id === "preview" && (
            <Line title="预览资源格式" hint="选择与本地资源包对应的纹理格式。">
              <Select
                label="预览资源格式"
                options={{ windows: "Windows / BC7", android: "Android / ASTC" }}
                value={state.settings.previewPlatform}
                change={(previewPlatform) => actions.patch({ previewPlatform })}
              />
            </Line>
          )}
        </div>
      ))}
      {!state.tools.length && <p className="bs-setting-empty">暂无检测结果。请在桌面端重新检测本机工具。</p>}
    </section>
  )
}

function PromptEditor({ state, actions }: StudioProps) {
  const [tab, setTab] = useState<keyof Prompts>("core")
  const [reset, setReset] = useState(false)
  const [text, setText] = useState<string | null>(null)
  const s = state.settings
  const controls = { core: "内置指令", global: "全局偏好", ...modes }
  const [pending, setPending] = useState<keyof Prompts>()
  const value = text ?? s.prompts[tab]
  const modified = value !== s.prompts[tab]
  useUnsaved(modified)
  const select = (key: keyof Prompts) => {
    setTab(key)
    setText(null)
    setPending(undefined)
  }
  return (
    <>
      <section className="bs-settings-group">
        <div className="bs-section-top">
          <h3>指令模板</h3>
          <div className="bs-actions">
            <button className="bs-btn" disabled={modified} onClick={() => void actions.importPrompts()}>
              <Upload size={14} />
              导入预设
            </button>
            <button className="bs-btn" disabled={modified} onClick={() => void actions.exportPrompts()}>
              <Download size={14} />
              导出预设
            </button>
          </div>
        </div>
        <div className="bs-tabs">
          {(Object.keys(controls) as (keyof Prompts)[]).map((key) => (
            <button
              key={key}
              aria-pressed={key === tab}
              onClick={() => {
                if (tab !== key) modified ? setPending(key) : select(key)
              }}
            >
              {controls[key]}
            </button>
          ))}
        </div>
        <p className="bs-footnote">
          {tab === "core"
            ? "用于所有工作模式。修改前建议先导出副本。"
            : tab === "global"
              ? "全局偏好会应用于所有工作区。"
              : `只在「${modes[tab]}」下应用这些附加指令。`}
        </p>
        <textarea
          className="bs-code-input"
          aria-label={controls[tab]}
          value={value}
          placeholder="写下希望 AI 遵循的制作习惯…"
          onChange={(e) => setText(e.target.value)}
          spellCheck={false}
        />
        <div className="bs-form-foot">
          <button
            className="bs-link"
            disabled={value === state.defaults.prompts[tab]}
            onClick={() => setReset(true)}
          >
            <RotateCcw size={14} />
            恢复默认
          </button>
          <div className="bs-actions">
            <small>{modified ? "更改尚未保存" : "已保存"}</small>
            <button
              disabled={!modified}
              className="bs-btn bs-black"
              onClick={() => {
                actions.patch({ prompts: { ...s.prompts, [tab]: value } })
                setText(null)
              }}
            >
              保存提示词
            </button>
          </div>
        </div>
      </section>
      <ProjectText state={state} actions={actions} type="project" key={state.workspace?.id} />
      {reset && (
        <Confirm
          title="恢复默认提示词？"
          body={`仅恢复「${controls[tab]}」的默认内容。`}
          cancel={() => setReset(false)}
          confirm={() => {
            actions.patch({ prompts: { ...s.prompts, [tab]: state.defaults.prompts[tab] } })
            setText(null)
            setReset(false)
          }}
          verb="恢复"
        />
      )}
      {pending && (
        <Confirm
          title="放弃未保存的修改？"
          body="切换模板会丢失当前更改。"
          cancel={() => setPending(undefined)}
          confirm={() => select(pending)}
          verb="放弃并切换"
        />
      )}
    </>
  )
}

function ProjectText({ state, actions, type }: StudioProps & { type: "notes" | "project" }) {
  const [text, setText] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const title = type === "project" ? "工作区指令" : "工程记忆"
  const value = text ?? state.memory[type]
  useUnsaved(value !== state.memory[type])
  return (
    <section className="bs-settings-group">
      <div className="bs-section-top">
        <h3>{title}</h3>
        <small className="bs-overflow">{state.workspace?.name}</small>
      </div>
      {state.workspace ? (
        <>
          <p className="bs-footnote">
            {type === "project"
              ? state.memory.trusted === false
                ? "发现来自外部或已修改的工作区指令，当前未启用。请检查内容，确认可信后再保存。"
                : "这些附加指令只对当前工作区生效。"
              : "记录当前作品的骨骼映射、材质选择和待办，供其他对话继续使用。"}
          </p>
          <textarea
            className="bs-code-input bs-short-input"
            value={value}
            aria-label={title}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="bs-actions bs-save-row">
            <button
              className="bs-btn bs-black"
              disabled={
                (value === state.memory[type] && !(type === "project" && state.memory.trusted === false)) ||
                saving
              }
              onClick={async () => {
                const m = { ...state.memory, [type]: value }
                setSaving(true)
                try {
                  await actions.saveMemory(m.project, m.notes)
                } finally {
                  setSaving(false)
                }
              }}
            >
              {saving
                ? "正在保存"
                : type === "project" && state.memory.trusted === false
                  ? "确认并启用"
                  : `保存${title}`}
            </button>
          </div>
        </>
      ) : (
        <p className="bs-footnote">打开工作区后可以在这里编辑{title}。</p>
      )}
    </section>
  )
}

function MemorySettings({ state, actions }: StudioProps) {
  const s = state.settings
  const [edits, setEdits] = useState(s.memoryCorrections)
  return (
    <>
      <section className="bs-settings-group">
        <div className="bs-section-top">
          <h3>跨工作区经验</h3>
        </div>
        <Line title="读取已有经验" hint="在新对话中参考本机其他工作区的制作与排错经验。">
          <Switch
            label="读取已有经验"
            on={s.memoryRead}
            change={(memoryRead) => actions.patch({ memoryRead })}
          />
        </Line>
        <Line title="生成经验" hint="Codex 会在后台提取和整合经验。模型请求可能消耗套餐额度或产生 API 费用。">
          <Switch
            label="生成经验"
            on={s.memoryWrite}
            change={(memoryWrite) => actions.patch({ memoryWrite })}
          />
        </Line>
        <div className="bs-plain-line">
          <strong>本机经验摘要</strong>
          <button className="bs-link" onClick={actions.revealMemory}>
            <FolderOpen size={15} />
            {android ? "导出经验 ZIP" : "查看目录"}
          </button>
        </div>
        <pre className="bs-memory-summary">
          {state.memory.summary || "还没有生成摘要。对话闲置一段时间后，Codex 才会尝试整理经验。"}
        </pre>
        <label className="bs-form-field">
          补充或纠正经验
          <textarea
            className="bs-code-input bs-short-input"
            value={edits}
            onChange={(e) => setEdits(e.target.value)}
            placeholder="写下已经验证的经验、适用条件，或需要修正的旧结论。"
          />
        </label>
        <div className="bs-actions bs-save-row">
          <small>开启记忆读取后对所有工作区生效，优先于自动摘要。</small>
          <button
            className="bs-btn bs-black"
            disabled={edits === s.memoryCorrections}
            onClick={() => actions.patch({ memoryCorrections: edits })}
          >
            保存更正
          </button>
        </div>
      </section>
      <ProjectText state={state} actions={actions} type="notes" key={state.workspace?.id} />
    </>
  )
}

function About({ actions }: StudioProps) {
  const [busy, setBusy] = useState("")
  const [license, setLicense] = useState("")
  const [update, setUpdate] = useState("")
  async function read(op: "license" | "update") {
    setBusy(op)
    try {
      const result = await actions.about(op)
      if (op === "license") setLicense(result)
      else setUpdate(result)
    } catch (e) {
      actions.notify(String(e), true)
    } finally {
      setBusy("")
    }
  }
  return (
    <>
      <div className="bs-about">
        <Mark size={58} />
        <div>
          <strong>BEM STUDIO</strong>
          <p>
            {android ? "Android 64 位" : "Windows x64"} / {version}
          </p>
        </div>
      </div>
      <section className="bs-settings-group">
        <Line title="版本更新" hint="手动检查 GitHub 发布版本。">
          <button className="bs-btn bs-black" disabled={!!busy} onClick={() => void read("update")}>
            <RefreshCw size={14} />
            {busy === "update" ? "正在检查" : "检查更新"}
          </button>
        </Line>
        {update && (
          <p className="bs-inline-note" role="status">
            {update}
          </p>
        )}
        <Line title="开源许可" hint="AGPL-3.0-only">
          <button className="bs-btn" disabled={!!busy} onClick={() => void read("license")}>
            {busy === "license" ? "正在读取" : "查看许可证"}
          </button>
        </Line>
        {license && <pre className="bs-license">{license}</pre>}
        <p className="bs-footnote">
          界面英文字体使用 Saira。Copyright 2020 The Saira Project Authors，SIL Open Font License 1.1。
        </p>
      </section>
    </>
  )
}

const pages: Record<Section, (props: ViewProps) => ReactNode> = {
  account: Accounts,
  model: ModelSettings,
  tools: android ? MobileEnvironment : Environment,
  prompts: PromptEditor,
  memory: MemorySettings,
  extensions: Extensions,
  about: About,
}
export function Preferences({ section, ...props }: ViewProps & { section: Section }) {
  const { state, navigate } = props
  const Page = pages[section]
  return (
    <div className="bs-preferences">
      <nav aria-label="设置" className="bs-settings-nav">
        <div className="bs-settings-brand">
          <Label>SETTINGS</Label>
          <h2>设置</h2>
        </div>
        {(Object.keys(labels) as Section[]).map((key) => {
          const Icon = labels[key][1]
          return (
            <button
              key={key}
              aria-current={section === key ? "page" : undefined}
              onClick={() => navigate(key)}
            >
              <Icon size={17} />
              {sectionNames[key]}
            </button>
          )
        })}
        {state.busy && (
          <button className="bs-return" onClick={() => navigate(null)}>
            <Busy />
            返回执行中的对话
          </button>
        )}
      </nav>
      <main key={section} className="bs-settings-main">
        <div className="bs-settings-page">
          <div className="bs-settings-heading">
            <Label>{labels[section][0]}</Label>
            <h1>{sectionNames[section]}</h1>
          </div>
          <Page {...props} />
        </div>
      </main>
    </div>
  )
}
