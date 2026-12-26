import { useEffect, useState } from "react"
import { ArrowUpRight, Check, Download, RefreshCw, Unplug, Link2 } from "lucide-react"
import type { StudioProps } from "../model"
import { mobile } from "../mobile"
import { Busy, Line, Select, Switch } from "./common"
import { sceneTitle, type LocalScene } from "./MobileBlender"

interface Status {
  runtime: boolean
  blender: boolean
  headless: boolean
  backend: "headless" | "external"
  arch: string
  abiWarning?: string
  paired: boolean
  error?: string
}
interface Scene extends LocalScene {
  cached?: boolean
  sceneAge?: number
  threadAge?: number
  protocol?: number
  studio: boolean
  python: boolean
}

export function MobileEnvironment({ state, actions }: StudioProps) {
  const [status, setStatus] = useState<Status>()
  const [scene, setScene] = useState<Scene>()
  const [code, setCode] = useState("")
  const [error, setError] = useState("")
  const [pending, setPending] = useState("")
  const active = !!pending
  const enabled = state.settings.mcp !== "off"
  const headless = status?.backend === "headless"
  const workspace = state.workspace?.id ?? ""
  async function doWork(label: string, fn: () => Promise<void>) {
    if (active) return
    setError("")
    setPending(label)
    try {
      await fn()
    } catch (e) {
      setError(String(e))
    } finally {
      setPending("")
    }
  }
  async function refresh() {
    setStatus(await mobile<Status>("status"))
  }
  useEffect(() => {
    const update = () => {
      if (!document.hidden) {
        setScene(undefined)
        void refresh().catch((e) => setError(String(e)))
      }
    }
    update()
    document.addEventListener("visibilitychange", update)
    return () => document.removeEventListener("visibilitychange", update)
  }, [])
  async function pair(token: string) {
    await mobile("pair", { token })
    setCode("")
    setScene(undefined)
    await refresh()
    if (token) setScene(await mobile<Scene>("scene", {}, workspace))
    else actions.notify("已清除配对码。现在可连接兼容的社区插件。")
  }
  return (
    <>
      <section className="bs-settings-group">
        <div className="bs-section-top">
          <h3>Blender 联动</h3>
          <span className="bs-tag">
            {headless
              ? status?.headless
                ? "内置 · 后台"
                : "轻量版"
              : status?.paired
                ? "已保存配对码"
                : "本机 · 9876"}
          </span>
        </div>
        <Line title="允许创作任务使用 Blender" hint="规划模式不会加载 MCP。">
          <Switch
            on={enabled}
            label="启用 Blender"
            disabled={state.busy}
            change={(v) => actions.toggleExtension("blender-community", v)}
          />
        </Line>
        {status?.abiWarning && <p className="bs-mobile-error">{status.abiWarning}</p>}
        {(status?.headless || headless) && (
          <Line title="工作方式" hint="切换会重连引擎。两个场景相互独立，使用 .blend 文件交接。">
            <Select
              label="Blender 工作方式"
              options={{ external: "外部插件", headless: "内置后台" }}
              value={status!.backend}
              disabled={active || state.busy}
              change={(backend) =>
                void doWork("切换 Blender", async () => {
                  await mobile("blenderBackend", { backend })
                  setScene(undefined)
                  setCode("")
                  await refresh()
                  await actions.refresh()
                })
              }
            />
          </Line>
        )}
        <div className="bs-phone-connect">
          {headless ? (
            <>
              <div className="bs-inline-note">
                <strong>{status?.headless ? "在 Studio 内完成建模" : "当前安装包缺少后台组件"}</strong>
                <p>
                  {status?.headless
                    ? "无需打开 Blender 应用。AI 可以在当前工程中打开、修改和另存 .blend。执行 Python 会按当前审批策略请求权限。"
                    : "安装带 Blender 的版本，或在上方切换到外部插件。不会自动连接其他场景。"}
                </p>
              </div>
              {status?.headless && (
                <p>
                  {workspace
                    ? "工作区 · " +
                      state.workspace?.name +
                      "。在工作区文件面板底部点「后台 Blender」可预览场景、另存副本。"
                    : "请先在首页新建或打开工作区，再读取场景。"}
                </p>
              )}
            </>
          ) : (
            <>
              {status && !status.headless && (
                <p className="bs-inline-note">
                  当前是轻量版。若希望不打开 Blender 窗口就能建模，可安装带 Blender 的完整版本。
                </p>
              )}
              <p>
                先导出插件，在 Blender 中从磁盘安装并启用。在 3D 视图侧栏打开 BEM Studio，点「开始连接」。
              </p>
              <div className="bs-actions">
                <button
                  className="bs-btn bs-black"
                  disabled={active || !status?.runtime}
                  onClick={() =>
                    void doWork("导出插件", async () => {
                      if (await mobile<boolean>("addon")) actions.notify("已导出 bem_studio.py")
                    })
                  }
                >
                  <Download size={16} />
                  导出插件
                </button>
                {status?.blender ? (
                  <button className="bs-btn" onClick={() => void actions.openTool("blender")}>
                    打开 Blender
                    <ArrowUpRight size={15} />
                  </button>
                ) : (
                  <button
                    className="bs-link"
                    onClick={() =>
                      actions.external("https://github.com/Wanderson-Magalhaes/blender_for_android/releases")
                    }
                  >
                    获取移植版
                    <ArrowUpRight size={15} />
                  </button>
                )}
              </div>
              <label htmlFor="pair">插件配对码</label>
              <div className="bs-pair-row">
                <input
                  id="pair"
                  autoCapitalize="none"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="输入插件显示的 16 位配对码"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
                <button
                  className="bs-btn bs-yellow"
                  disabled={active || state.busy || !code.trim()}
                  onClick={() => void doWork("配对", () => pair(code.trim()))}
                >
                  <Link2 size={16} />
                  配对
                </button>
              </div>
              <p>
                同一时间只打开一个插件。使用已有社区插件时请清除配对码，仅在可信设备上启用。分片传输功能需要
                Studio 插件。
              </p>
            </>
          )}
          <div className="bs-actions">
            <button
              className="bs-btn"
              disabled={active || (headless && (!workspace || !status?.headless || state.busy))}
              onClick={() =>
                void doWork("读取场景", async () => {
                  setScene(undefined)
                  setScene(await mobile<Scene>("scene", {}, workspace))
                })
              }
            >
              <RefreshCw size={15} />
              读取场景
            </button>
            {!headless && status?.paired && (
              <button
                className="bs-link"
                disabled={active || state.busy}
                onClick={() => void doWork("清除配对", () => pair(""))}
              >
                <Unplug size={15} />
                清除配对
              </button>
            )}
          </div>
          {pending && <Busy>正在{pending}</Busy>}
          {error && (
            <p role="alert" className="bs-mobile-error">
              {error}
            </p>
          )}
          {scene && (
            <div className="bs-inline-note" role="status">
              <strong>
                {!scene.cached && <Check size={15} />} {scene.name} · {scene.objects} 个对象
              </strong>
              <p>
                {scene.backend === "headless"
                  ? "后台 Blender " + (scene.version ?? "") + " · " + sceneTitle(scene)
                  : scene.cached
                    ? "上次场景快照" +
                      (typeof scene.sceneAge === "number"
                        ? "（" + Math.ceil(scene.sceneAge / 1000) + " 秒前）"
                        : "") +
                      "。插件目前无法访问场景主线程，不会重复提交修改。"
                    : scene.studio
                      ? scene.python
                        ? "Studio 插件已允许 Python 操作。"
                        : "场景读取成功。建模前请在 Blender 面板确认允许 Python。"
                      : "社区插件已响应。请先确认场景正确，再开始创作。"}
              </p>
              {scene.warning && <p className="bs-mobile-error">{scene.warning}</p>}
              {scene.backgroundWarning && <p>系统未允许后台运行。操作时请保持 Studio 在前台。</p>}
            </div>
          )}
        </div>
      </section>
      <section className="bs-settings-group">
        <div className="bs-section-top">
          <h3>手机运行环境{status?.arch ? " · " + status.arch : ""}</h3>
          <button
            className="bs-link"
            disabled={active}
            onClick={() =>
              void doWork("更新状态", async () => {
                await refresh()
                await actions.refresh()
              })
            }
          >
            <RefreshCw size={14} />
            刷新
          </button>
        </div>
        {status?.error && <p className="bs-mobile-error">{status.error}</p>}
        {state.tools
          .filter((t) => t.id !== "preview")
          .map((t) => (
            <Line key={t.id} title={t.name} hint={t.path}>
              <span className="bs-tag">{t.status}</span>
            </Line>
          ))}
        <Line
          title="原生预览资源"
          hint={state.settings.overrides.preview || "可以导入含 manifest.json 的解压目录副本。"}
        >
          <button className="bs-btn" disabled={state.busy} onClick={() => void actions.selectTool("preview")}>
            导入目录
          </button>
        </Line>
        <Line title="预览资源格式">
          <Select
            label="预览资源格式"
            options={{ android: "Android / ASTC", windows: "Windows / BC7" }}
            value={state.settings.previewPlatform}
            change={(previewPlatform) => actions.patch({ previewPlatform })}
          />
        </Line>
        <Line title="任务通知" hint="切换应用后可从通知返回当前任务。系统仍可能回收进程。">
          <button
            className="bs-btn"
            onClick={() => void mobile("notifications").catch((e) => actions.notify(String(e), true))}
          >
            允许通知
          </button>
        </Line>
        <Line title="组件来源" hint="导出本机运行组件的版本、许可和来源清单。">
          <button
            className="bs-btn"
            onClick={() => void mobile("notices").catch((e) => actions.notify(String(e), true))}
          >
            导出
          </button>
        </Line>
      </section>
    </>
  )
}
