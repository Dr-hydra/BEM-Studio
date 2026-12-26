import { Component, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { invoke } from "@tauri-apps/api/core"
import { android } from "../mobile"
import {
  AlertTriangle,
  Axis3D,
  Camera,
  Paperclip,
  Check,
  CircleAlert,
  Eye,
  EyeOff,
  Focus,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
} from "lucide-react"
import { defaults, makePlan, parametersFor, type Opened } from "./selection"
import { initialStatus, Stage } from "./stage"
import type { Mode } from "./material"
import "./preview.css"

function Fault({ detail, retry }: { detail: string; retry: () => void }) {
  return (
    <div className="bp-fault" role="alert">
      <CircleAlert size={26} strokeWidth={1.6} />
      <strong>无法显示预览</strong>
      <span>{detail}</span>
      <button type="button" onClick={retry}>
        <RefreshCw size={14} />
        重新加载
      </button>
    </div>
  )
}

// A malformed package must never unmount the conversation or workspace.
class Boundary extends Component<{ children: ReactNode; retry: () => void }> {
  state = { message: "" }
  static getDerivedStateFromError(reason: unknown) {
    return { message: String(reason) }
  }
  render() {
    return this.state.message ? (
      <Fault retry={this.props.retry} detail={this.state.message} />
    ) : (
      this.props.children
    )
  }
}

type Tab = "options" | "parts" | "details"
type PreviewInput = { path: string; attach?: (image: File) => Promise<void> }
function Viewer({ opened, path, reload, attach }: PreviewInput & { opened: Opened; reload: () => void }) {
  const m = opened.manifest
  const [settings, setSettings] = useState(() => defaults(m))
  const [values, setValues] = useState(settings.values)
  const [hidden, setHidden] = useState(() => new Set<number>())
  const [tab, setTab] = useState<Tab>("options")
  const [mode, setMode] = useState<Mode>("textured")
  const [copy, setCopy] = useState("")
  const [problem, setProblem] = useState("")
  const [status, setStatus] = useState(initialStatus)
  const plan = useMemo(() => makePlan(m, settings), [m, settings])
  const params = useMemo(() => parametersFor(m, plan, values), [m, plan, values])
  const canvas = useRef<HTMLCanvasElement>(null)
  const stage = useRef<Stage | null>(null)
  const resource = useRef(settings.resource)

  useEffect(() => {
    if (!canvas.current) return
    try {
      const element = canvas.current
      const current = new Stage(element, path, opened, setStatus)
      const lost = (event: Event) => {
        event.preventDefault()
        setProblem("图形设备连接中断，请重新载入模型")
      }
      element.addEventListener("webglcontextlost", lost)
      stage.current = current
      return () => {
        element.removeEventListener("webglcontextlost", lost)
        current.dispose()
        stage.current = null
      }
    } catch (error) {
      setProblem("请检查 WebGL 2 图形加速是否可用。" + String(error))
    }
  }, [opened, path, problem])
  useEffect(() => {
    if (!plan.valid) return
    let live = true
    const refit = resource.current !== settings.resource
    resource.current = settings.resource
    stage.current
      ?.load(plan)
      .then(() => {
        if (live && refit) stage.current?.focus()
      })
      .catch((err) => {
        if (live) setProblem(String(err))
      })
    return () => {
      live = false
    }
  }, [plan, settings.resource])
  useEffect(() => {
    if (plan.valid) stage.current?.apply(params, mode, hidden)
  }, [params, plan, mode, hidden])
  useEffect(() => {
    if (!copy) return
    const timer = setTimeout(() => setCopy(""), 2400)
    return () => clearTimeout(timer)
  }, [copy])

  function reset() {
    const initial = defaults(m)
    setSettings(initial)
    setValues(initial.values)
    setHidden(new Set())
  }
  async function capture(toChat = false) {
    try {
      if (!stage.current) return
      if (toChat && attach) {
        const image = await stage.current.screenshot()
        await attach(new File([image], "预览.png", { type: "image/png" }))
        return
      }
      await stage.current?.copyImage()
      setCopy("截图已复制")
    } catch {
      setCopy(toChat ? "未能附加截图" : "复制失败，请检查剪贴板权限")
    }
  }
  if (problem)
    return (
      <div className="bp-root">
        <Fault retry={reload} detail={problem} />
      </div>
    )
  const busy = status.phase !== "ready"
  const allHidden = plan.meshes.length > 0 && plan.meshes.every((v) => hidden.has(v.id))
  const hasControls =
    m.appearances?.length || m.target.resources?.length || plan.groups.length || plan.parameters.length
  const notices = [
    ...(plan.missing ? ["有 " + plan.missing + " 个保留部件缺少匹配的原生预览资源。"] : []),
    ...(opened.native.status === "invalid" ? [opened.native.message ?? "预览资源读取失败"] : []),
    ...(opened.native.status === "partial" ? ["部分原生部件或贴图未能匹配。"] : []),
    ...status.errors,
  ]
  return (
    <section className="bp-root" aria-label="BEM 模型预览">
      <div className="bp-hud">
        <div className="bp-switch" aria-label="显示模式">
          {(
            [
              ["textured", "贴图"],
              ["solid", "白模"],
              ["wire", "线框"],
            ] as const
          ).map(([id, title]) => (
            <button type="button" key={id} aria-pressed={mode === id} onClick={() => setMode(id)}>
              {title}
            </button>
          ))}
        </div>
        <div className="bp-icons">
          <button type="button" aria-label="复位视角" title="复位视角" onClick={() => stage.current?.focus()}>
            <Focus size={16} />
          </button>
          <button
            type="button"
            aria-label="复制预览截图"
            title="复制预览截图"
            disabled={busy || !status.triangles || !plan.valid || allHidden}
            onClick={() => void capture()}
          >
            {copy === "截图已复制" ? <Check size={16} /> : <Camera size={16} />}
          </button>
          {attach && (
            <button
              type="button"
              aria-label="将当前视角附加到对话"
              title="将当前视角附加到对话（不会自动发送）"
              disabled={busy || !status.triangles || !plan.valid || allHidden}
              onClick={() => void capture(true)}
            >
              <Paperclip size={16} />
            </button>
          )}
          <button type="button" aria-label="重新读取模型" title="重新读取模型" onClick={reload}>
            <RefreshCw size={15} />
          </button>
        </div>
      </div>
      <div className="bp-view" data-mode={mode}>
        <canvas
          ref={canvas}
          aria-label={
            android ? "模型视口，单指旋转，双指平移或缩放" : "模型视口，拖动旋转，右键拖动平移，滚轮缩放"
          }
          onContextMenu={(e) => e.preventDefault()}
        />
        <div className="bp-overlay">
          {!plan.valid ? (
            <span className="bp-toast">选项组合冲突，请重选或恢复默认值</span>
          ) : busy ? (
            <span className="bp-toast">
              <LoaderCircle className="bp-spin" size={14} />
              {status.phase === "geometry"
                ? "正在读取网格"
                : "加载贴图 " + status.loaded + " / " + status.total}
            </span>
          ) : allHidden ? (
            <button type="button" className="bp-toast" onClick={() => setHidden(new Set())}>
              显示所有网格
            </button>
          ) : !status.triangles ? (
            <span className="bp-empty">
              {status.errors[0] ?? (plan.missing ? "当前外观依赖未加载的原生部件" : "当前选项没有可见网格")}
            </span>
          ) : copy ? (
            <span className="bp-toast" role="status">
              {copy}
            </span>
          ) : null}
        </div>
        <div className="bp-views">
          <Axis3D size={16} />
          {(
            [
              ["front", "正"],
              ["side", "侧"],
              ["back", "背"],
            ] as const
          ).map(([id, title]) => (
            <button type="button" key={id} title={title + "面视角"} onClick={() => stage.current?.focus(id)}>
              {title}
            </button>
          ))}
        </div>
        <span className="bp-caption" title="静态预览，游戏着色器和动作需实机确认">
          STATIC / BEM {opened.format}
        </span>
      </div>
      <div className="bp-tabs" aria-label="预览设置">
        {(
          [
            ["options", "外观"],
            ["parts", "部件"],
            ["details", "信息"],
          ] as const
        ).map(([id, label]) => (
          <button type="button" key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>
            {label}
            {id === "details" && notices.length > 0 ? <AlertTriangle size={12} /> : null}
          </button>
        ))}
        <button type="button" className="bp-reset" onClick={reset} title="恢复默认外观和可见性">
          <RotateCcw size={13} />
          重置
        </button>
      </div>
      <div className="bp-controls">
        {notices.length > 0 && tab !== "details" && (
          <button type="button" className="bp-notice" onClick={() => setTab("details")}>
            <AlertTriangle size={13} />
            <span>{notices[0]}</span>
          </button>
        )}
        {tab === "options" && (
          <>
            {(m.target.resources?.length ?? 0) > 0 && (
              <label className="bp-field">
                <span>目标资源</span>
                <select
                  value={settings.resource}
                  onChange={(e) => setSettings({ ...settings, resource: e.target.value })}
                >
                  {m.target.resources?.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name ?? r.id}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {(m.appearances?.length ?? 0) > 0 && (
              <label className="bp-field">
                <span>整套外观</span>
                <select
                  value={settings.appearance}
                  onChange={(e) => setSettings({ ...settings, appearance: e.target.value })}
                >
                  {m.appearances?.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name ?? a.id}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {plan.groups.map((g) => (
              <label className="bp-field" key={g.id}>
                <span title={g.name ?? g.id}>{g.name ?? g.id}</span>
                <select
                  value={settings.options[g.id]}
                  onChange={(e) =>
                    setSettings({ ...settings, options: { ...settings.options, [g.id]: e.target.value } })
                  }
                >
                  {g.choices.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name ?? c.id}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            {plan.parameters.map((p) => (
              <label key={p.id} className="bp-field">
                <span title={p.name ?? p.id}>{p.name ?? p.id}</span>
                <div className="bp-range">
                  <input
                    type="range"
                    min={p.min}
                    max={p.max}
                    step={p.step || 1}
                    value={values[p.id]}
                    onChange={(e) => setValues({ ...values, [p.id]: Number(e.target.value) })}
                  />
                  <output>{values[p.id]}</output>
                </div>
              </label>
            ))}
            {!hasControls && <p>该作品没有可调选项，可在「部件」中检查网格。</p>}
          </>
        )}
        {tab === "parts" && (
          <>
            {!plan.meshes.length && <p>当前外观没有可预览的网格。</p>}
            {plan.meshes.map((mesh) => (
              <button
                type="button"
                className="bp-part"
                key={mesh.id}
                aria-pressed={!hidden.has(mesh.id)}
                onClick={() => {
                  const next = new Set(hidden)
                  if (next.has(mesh.id)) next.delete(mesh.id)
                  else next.add(mesh.id)
                  setHidden(next)
                }}
              >
                {hidden.has(mesh.id) ? <EyeOff size={15} /> : <Eye size={15} />}
                <span title={mesh.name}>{mesh.name}</span>
                <small>{mesh.descriptor.nativeTarget !== undefined ? "原生" : "替换"}</small>
              </button>
            ))}
          </>
        )}
        {tab === "details" && (
          <>
            <dl>
              <div>
                <dt>顶点</dt>
                <dd>{status.vertices.toLocaleString()}</dd>
              </div>
              <div>
                <dt>三角面</dt>
                <dd>{status.triangles.toLocaleString()}</dd>
              </div>
              <div>
                <dt>颜色贴图</dt>
                <dd>
                  {status.loaded} / {status.total}
                </dd>
              </div>
              <div>
                <dt>预览资源</dt>
                <dd>{opened.native.version ?? "未载入"}</dd>
              </div>
            </dl>
            <p>
              {android ? "单指拖动旋转，双指平移或捏合缩放。" : "拖动旋转，右键拖动平移，滚轮缩放。"}
              预览使用静态几何和近似材质，游戏着色器、骨骼动画和特效需实机确认。
            </p>
            {notices.map((note, i) => (
              <p className="bp-issue" key={i}>
                {note}
              </p>
            ))}
          </>
        )}
      </div>
    </section>
  )
}

function Load({ path, reload, attach }: PreviewInput & { reload: () => void }) {
  const [opened, setOpened] = useState<Opened>()
  const [fault, setFault] = useState("")
  useEffect(() => {
    let live = true
    invoke<Opened>("bem_preview", { path })
      .then((result) => {
        if (live) setOpened(result)
      })
      .catch((error) => {
        if (live) setFault(String(error))
      })
    return () => {
      live = false
    }
  }, [path])
  if (fault)
    return (
      <div className="bp-root">
        <Fault detail={fault} retry={reload} />
      </div>
    )
  if (!opened)
    return (
      <div className="bp-root">
        <div className="bp-fault">
          <LoaderCircle size={22} className="bp-spin" />
          读取模型清单
        </div>
      </div>
    )
  return <Viewer path={path} opened={opened} reload={reload} attach={attach} />
}

export default function BemPreview({ path, attach }: PreviewInput) {
  const [revision, setRevision] = useState(0)
  const retry = () => setRevision((i) => i + 1)
  return (
    <Boundary key={path + "|" + revision} retry={retry}>
      <Load path={path} reload={retry} attach={attach} />
    </Boundary>
  )
}
