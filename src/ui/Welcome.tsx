import { useState } from "react"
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

export function Welcome({ state, actions, navigate }: ViewProps) {
  const [later, setLater] = useState(() => sessionStorage.getItem("bem:snooze-connect") === "1")
  const waiting = state.account.pending
  const connected =
    state.settings.provider === "chatgpt"
      ? state.account.loggedIn
      : state.settings.profiles.some((p) => p.id === state.settings.provider)
  const chooseFolder = (create: boolean) => void actions.openWorkspace(create)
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
            <p>选择一个本地文件夹，开始制作、转换或检查 BEM 模型。</p>
            <div className="bs-actions">
              <button
                className="bs-btn bs-yellow bs-btn-lg"
                onClick={() => chooseFolder(false)}
                title="打开工作区 (Ctrl+O)"
              >
                <FolderOpen size={19} />
                打开工作区
              </button>
              <button className="bs-btn bs-black bs-btn-lg" onClick={() => chooseFolder(true)}>
                <FolderPlus size={19} />
                新建工作区
              </button>
            </div>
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
