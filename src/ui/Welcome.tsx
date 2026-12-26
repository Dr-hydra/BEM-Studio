import { useEffect, useState } from "react"
import {
  ArrowRight,
  Blocks,
  Check,
  CircleUserRound,
  FolderOpen,
  FolderPlus,
  RectangleEllipsis,
} from "lucide-react"
import type { ViewProps } from "./common"
import { Label, providerName } from "./common"
import { Assembly, Contours } from "./Artwork"
import { android, mobile } from "../mobile"

export function Welcome({ state, actions, navigate }: ViewProps) {
  const [later, setLater] = useState(() => sessionStorage.getItem("bem:snooze-connect") === "1")
  const waiting = state.account.pending
  const abiWarning = android && state.tools.find((t) => t.id === "codex")?.warning
  const connected =
    state.settings.provider === "chatgpt"
      ? state.account.loggedIn
      : state.settings.profiles.some((p) => p.id === state.settings.provider)
  const [recoverable, setRecoverable] = useState<string[]>([])
  const [resuming, setResuming] = useState(false)
  useEffect(() => {
    if (!android || state.workspaces.length) return
    let active = true
    void mobile<{ name: string }[]>("workspace", { mode: "unregistered" })
      .then((rows) => {
        if (active) setRecoverable(rows.slice(0, 3).map((row) => row.name))
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [state.workspaces.length])
  async function resume(name: string) {
    if (resuming) return
    setResuming(true)
    try {
      const opened = await mobile<{ id: string } | null>("workspace", { mode: "resume", name })
      if (opened) actions.selectWorkspace(opened.id)
    } catch (e) {
      actions.notify(String(e), true)
    } finally {
      setResuming(false)
    }
  }
  return (
    <section className="bs-home" aria-label="开始创作">
      <Contours />
      <div className="bs-home-content">
        <div className="bs-hero">
          <div className="bs-hero-copy">
            <Label>BETTER ENDFIELD</Label>
            <h1 lang="en" aria-label="BEM Studio">
              BEM <span>Studio</span>
            </h1>
            <h2>模型创作工作台</h2>
            {abiWarning && (
              <p className="bs-mobile-error" role="status">
                {abiWarning}
              </p>
            )}
            <p>
              {android
                ? "选择手机文件夹或新建工作区。创作文件保存在应用内，可与手机目录同步新增文件。"
                : "选择一个本地文件夹，开始制作、转换或检查 BEM 模型。"}
            </p>
            <div className="bs-actions">
              <button
                className="bs-btn bs-yellow bs-btn-lg"
                onClick={() => void actions.openWorkspace()}
                title="打开工作区 (Ctrl+O)"
              >
                <FolderOpen size={19} />
                打开工作区
              </button>
              <button className="bs-btn bs-black bs-btn-lg" onClick={() => void actions.openWorkspace(true)}>
                <FolderPlus size={19} />
                新建工作区
              </button>
            </div>
            {android && (state.workspaces.length > 0 || recoverable.length > 0) && (
              <div className="bs-workspace-recent">
                <strong>{state.workspaces.length ? "最近使用" : "发现已有工作区 · 点按恢复"}</strong>
                {(state.workspaces.length
                  ? state.workspaces.slice(0, 3)
                  : recoverable.map((name) => ({ id: "", name }))
                ).map((work) => (
                  <button
                    key={work.id || work.name}
                    disabled={resuming}
                    onClick={() => (work.id ? actions.selectWorkspace(work.id) : void resume(work.name))}
                  >
                    <FolderOpen size={15} />
                    <span className="bs-overflow">{work.name}</span>
                    <ArrowRight size={16} />
                  </button>
                ))}
              </div>
            )}
          </div>
          <Assembly />
        </div>
        <div className="bs-connect">
          <div className="bs-section-top">
            <h3>{connected ? "当前服务" : later ? "工作准备" : "连接 AI"}</h3>
            <span className="bs-hatch" aria-hidden />
            {!connected && !later && (
              <button
                className="bs-link"
                onClick={() => {
                  sessionStorage.setItem("bem:snooze-connect", "1")
                  setLater(true)
                }}
              >
                稍后配置
              </button>
            )}
          </div>
          <div className="bs-connect-options">
            {(connected || later) && !waiting ? (
              <>
                <button className="bs-choice" onClick={() => navigate("account")}>
                  {connected ? <Check size={23} /> : <CircleUserRound size={23} />}
                  <span>
                    <b>{connected ? providerName(state) : "连接 AI"}</b>
                    <small>
                      {connected
                        ? state.settings.model || "使用服务的默认模型"
                        : "登录 ChatGPT 或配置 API 供应商"}
                    </small>
                  </span>
                  <ArrowRight size={18} />
                </button>
                <button className="bs-choice" onClick={() => navigate("tools")}>
                  <Blocks size={23} />
                  <span>
                    <b>检查运行环境</b>
                    <small>管理 Blender 和本机工具</small>
                  </span>
                  <ArrowRight size={18} />
                </button>
              </>
            ) : (
              <>
                <button
                  className="bs-choice"
                  aria-label={waiting ? "取消登录" : "使用 ChatGPT 继续"}
                  onClick={() => void (waiting ? actions.cancelLogin() : actions.login())}
                >
                  <CircleUserRound size={23} />
                  <span>
                    <b>{waiting ? "取消登录" : "使用 ChatGPT 继续"}</b>
                    <small>{waiting ? "等待浏览器授权…" : "在浏览器中授权使用套餐额度"}</small>
                  </span>
                  <ArrowRight size={18} />
                </button>
                <button
                  className="bs-choice"
                  aria-label="配置 API 供应商"
                  onClick={() => navigate("account")}
                >
                  <RectangleEllipsis size={23} />
                  <span>
                    <b>配置 API 供应商</b>
                    <small>连接兼容 Responses API 的服务</small>
                  </span>
                  <ArrowRight size={18} />
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
