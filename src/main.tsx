import React, { lazy, Suspense, useSyncExternalStore, useState, useEffect } from "react"
import { createRoot } from "react-dom/client"
import { isTauri, invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { getCurrentWebview } from "@tauri-apps/api/webview"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { Studio } from "./ui/Studio"
import { android } from "./mobile"
import "./ui/mobile.css"
import { buildController } from "./controller"
import type { Entry } from "./model"

const desktop = isTauri()
const controller = buildController((op, arg, wid, tid) => {
  if (!desktop) return Promise.reject("请在 BEM Studio 应用中使用本机功能。")
  return invoke("studio", { op, arg, wid, tid })
}, desktop)
const BemPreview = lazy(() => import("./preview"))

class Boundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <div style={{ padding: 26 }}>
        无法显示此视图。<button onClick={() => this.setState({ failed: false })}>重试</button>
      </div>
    ) : (
      this.props.children
    )
  }
}

function Asset({ entry, wid }: { entry: Entry; wid: string }) {
  const [file, setFile] = useState<{ text?: string; image?: string; error?: string } | null>()
  const bem = /\.(bem|zip)$/i.test(entry.name)
  useEffect(() => {
    if (bem) return
    let mounted = true
    invoke<typeof file>("studio", { op: "fileRead", wid, tid: "", arg: { path: entry.path } }).then(
      (v) => {
        if (mounted) setFile(v)
      },
      (e) => {
        if (mounted) setFile({ error: String(e) })
      },
    )
    return () => {
      mounted = false
    }
  }, [wid, entry.path, bem])
  if (bem)
    return (
      <Suspense fallback={<p style={{ padding: 20 }}>正在加载 3D 预览…</p>}>
        <BemPreview path={entry.path} attach={(image) => controller.actions.paste(image, "preview")} />
      </Suspense>
    )
  if (file?.image)
    return (
      <img
        src={file.image}
        alt={entry.name}
        style={{ width: "100%", height: "100%", objectFit: "contain" }}
      />
    )
  if (file?.text != null)
    return (
      <pre
        style={{
          height: "100%",
          margin: 0,
          overflow: "auto",
          whiteSpace: "pre-wrap",
          wordBreak: "break-word",
          fontSize: 13,
          lineHeight: 1.7,
          padding: 16,
          userSelect: "text",
        }}
      >
        {file.text}
      </pre>
    )
  return (
    <p style={{ padding: 20 }}>
      {file === undefined ? "正在读取…" : file?.error || "该文件请在对应的创作工具中打开。"}
    </p>
  )
}

function App() {
  const s = useSyncExternalStore(controller.subscribe, controller.snapshot)
  const entry = s.selected
  const previewSlot =
    entry && s.workspace && s.panel && !entry.dir && !entry.name.endsWith(".blend") ? (
      <Boundary
        key={[entry.path, entry.modified, s.settings.overrides.preview, s.settings.previewPlatform].join("|")}
      >
        <Asset entry={entry} wid={s.workspace.id} />
      </Boundary>
    ) : undefined
  return <Studio state={{ ...s, previewSlot }} actions={controller.actions} />
}
async function run() {
  if (desktop) {
    await listen<Parameters<typeof controller.receive>[0]>("studio-event", (e) =>
      controller.receive(e.payload),
    )
    if (android) {
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) void controller.flush()
      })
      return controller.init()
    }
    await getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === "drop") void controller.actions.attach(payload.paths)
    })
    await getCurrentWindow().onCloseRequested(async (e) => {
      e.preventDefault()
      try {
        await controller.flush()
      } finally {
        await getCurrentWindow().destroy()
      }
    })
  }
  await controller.init()
}
createRoot(document.getElementById("root")!).render(
  <Boundary>
    <App />
  </Boundary>,
)
run().catch((e) => {
  controller.actions.notify("初始化失败 · " + String(e), true)
  void controller.init()
})
