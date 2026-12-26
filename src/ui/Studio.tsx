import { useEffect, useRef, useState } from "react"
import {
  ArrowLeft,
  ArrowRight,
  Blocks,
  Check,
  ChevronRight,
  CircleAlert,
  CircleUserRound,
  FolderOpen,
  PanelLeft,
  PanelRight,
  Settings as SettingsIcon,
  X,
} from "lucide-react"
import type { StudioProps } from "../model"
import { android, mobile } from "../mobile"
import {
  Busy,
  Confirm,
  IconButton,
  providerName,
  sectionNames,
  Unsaved,
  type Section,
  type WidthStyle,
} from "./common"
import { Mark } from "./Artwork"
import { Welcome } from "./Welcome"
import { WorkspacePicker } from "./WorkspaceLocation"
import { Sidebar } from "./Sidebar"
import { Conversation } from "./Conversation"
import { FilePanel } from "./FilePanel"
import { Preferences } from "./Preferences"
import "./studio.css"

function widthWithin(value: number, upper: number) {
  return Math.min(Math.max(300, value), Math.max(300, upper))
}

function ResizePanel({
  width,
  max,
  onResize,
}: {
  width: number
  max: number
  onResize: (v: number) => void
}) {
  const drag = useRef<{ x: number; width: number } | null>(null)
  return (
    <div
      className="bs-resize"
      role="separator"
      aria-label="调整文件面板宽度"
      aria-orientation="vertical"
      aria-valuenow={width}
      aria-valuemin={300}
      aria-valuemax={Math.max(300, max)}
      tabIndex={0}
      onDoubleClick={() => onResize(400)}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
          event.preventDefault()
          onResize(width + (event.key === "ArrowLeft" ? 24 : -24))
        }
      }}
      onPointerDown={(event) => {
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        drag.current = { x: event.clientX, width }
      }}
      onPointerMove={(event) => {
        if (drag.current) onResize(drag.current.width + drag.current.x - event.clientX)
      }}
      onLostPointerCapture={() => {
        drag.current = null
      }}
      onPointerUp={() => {
        drag.current = null
      }}
    />
  )
}

export function Studio({ state, actions }: StudioProps) {
  const [section, selectPage] = useState<Section | null>(null)
  const [nextPage, confirmPage] = useState<Section | null>()
  const dirty = useRef(new Set<string>())
  function navigate(page: Section | null) {
    if (page === section) return
    if (dirty.current.size) confirmPage(page)
    else selectPage(page)
  }
  const [expanded, setExpanded] = useState(() => !android && localStorage.getItem("bem:sidebar") !== "0")
  const [requested, setRequested] = useState(() => Number(localStorage.getItem("bem:file-width")) || 400)
  const [viewport, setViewport] = useState(window.innerWidth)
  const [ignoredToast, ignoreToast] = useState<StudioProps["state"]["toast"]>()
  const hasWork = !!state.workspace
  const showPanel = hasWork && state.panel && !section
  const sidebar =
    (hasWork || state.workspaces.length > 0) && expanded && !section && (!showPanel || viewport >= 1100)
  const navWidth = viewport > 1440 ? 264 : viewport < 1180 ? 216 : 238
  const maxPanel = Math.max(
    300,
    viewport - (sidebar ? navWidth : 0) - Math.min(450, Math.round(viewport * 0.4)),
  )
  const fileWidth = widthWithin(requested, maxPanel)
  const props = { state, actions, navigate }
  const narrow = android && viewport < 920
  const sidebarProps = narrow
    ? {
        ...props,
        actions: {
          ...actions,
          newThread: () => {
            setExpanded(false)
            return actions.newThread()
          },
          selectThread: (id: string) => {
            setExpanded(false)
            return actions.selectThread(id)
          },
          selectWorkspace: (id: string) => {
            setExpanded(false)
            return actions.selectWorkspace(id)
          },
        },
      }
    : props
  useEffect(() => {
    if (narrow) setExpanded(false)
  }, [narrow, state.workspace?.id, state.thread?.id])
  useEffect(() => {
    if (state.panel && narrow) setExpanded(false)
  }, [narrow, state.panel])
  useEffect(() => {
    if (!android) return
    function back() {
      const dialog = document.querySelector("dialog[open]")
      if (dialog) dialog.dispatchEvent(new Event("cancel", { cancelable: true }))
      else if (document.querySelector('.bs-popup [aria-expanded="true"]')) {
        document.querySelector<HTMLButtonElement>('.bs-popup [aria-expanded="true"]')?.click()
      } else if (section) navigate(null)
      else if (showPanel) actions.panel(false)
      else if (expanded) setExpanded(false)
      else void mobile("background")
    }
    window.addEventListener("bem-back", back)
    return () => window.removeEventListener("bem-back", back)
  })
  useEffect(() => {
    const onResize = () => setViewport(window.innerWidth)
    window.addEventListener("resize", onResize)
    return () => window.removeEventListener("resize", onResize)
  }, [])
  useEffect(() => {
    if (!android) localStorage.setItem("bem:sidebar", expanded ? "1" : "0")
  }, [expanded])
  useEffect(() => {
    localStorage.setItem("bem:file-width", String(requested))
  }, [requested])
  function toggleSidebar() {
    if (showPanel && viewport < 1100) {
      actions.panel(false)
      setExpanded(true)
    } else setExpanded((x) => !x)
  }
  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || document.querySelector("dialog[open]") || e.altKey) return
      const key = e.key.toLowerCase()
      if (e.ctrlKey || e.metaKey) {
        const canChange = !state.busy && !section
        if (key === ",") navigate(section ? null : "account")
        else if (key === "o" && canChange) void actions.openWorkspace(e.shiftKey)
        else if (key === "n" && canChange && hasWork) actions.newThread()
        else if (key === "b" && hasWork && !section) toggleSidebar()
        else if (key === "e" && hasWork && !section) actions.panel(!state.panel)
        else return
        e.preventDefault()
      } else if (e.key === "Escape" && section) {
        e.preventDefault()
        navigate(null)
      }
    }
    window.addEventListener("keydown", shortcut)
    return () => window.removeEventListener("keydown", shortcut)
  })
  const toast = state.toast && state.toast !== ignoredToast ? state.toast : undefined
  const sizes: WidthStyle = { "--sidebar": `${navWidth}px`, "--panel-width": `${fileWidth}px` }
  const path = state.workspace?.path || ""
  return (
    <div className={android ? "bs-app bs-mobile" : "bs-app"} style={sizes}>
      <header className="bs-title">
        <div className="bs-product">
          <Mark size={28} />
          <span>
            BEM <em>STUDIO</em>
          </span>
        </div>
        {section ? (
          <div className="bs-headpath">
            <button className="bs-title-button" onClick={() => navigate(null)} title="返回工作台 (Esc)">
              <ArrowLeft />
              返回工作台
            </button>
            <ChevronRight size={14} />
            <strong>{sectionNames[section]}</strong>
          </div>
        ) : (
          (hasWork || state.workspaces.length > 0) && (
            <div className="bs-headpath">
              <IconButton
                label={sidebar ? "收起侧栏 (Ctrl+B)" : "展开侧栏 (Ctrl+B)"}
                icon={PanelLeft}
                onClick={toggleSidebar}
                aria-pressed={sidebar}
              />
              {state.workspace && (
                <>
                  <button
                    className="bs-title-button bs-where"
                    onClick={() => (android ? actions.panel(!showPanel) : actions.reveal(path))}
                    title={path}
                  >
                    <FolderOpen />
                    <span>{state.workspace.name}</span>
                  </button>
                  <ChevronRight size={14} />
                  <strong>{state.thread?.title || "新建对话"}</strong>
                </>
              )}
            </div>
          )
        )}
        <div className="bs-headtools">
          {hasWork && !section && (
            <button className="bs-title-button bs-service" onClick={() => navigate("account")}>
              <CircleUserRound />
              <span>{providerName(state)}</span>
            </button>
          )}
          {!section && (
            <>
              <button
                className="bs-title-button"
                aria-label="扩展管理"
                onClick={() => navigate("extensions")}
                title="管理 Skills 和 MCP"
              >
                <Blocks />
                <span>扩展管理</span>
              </button>
              <button
                className="bs-title-button"
                aria-label="设置"
                onClick={() => navigate("account")}
                title="设置 (Ctrl+,)"
              >
                <SettingsIcon />
                <span>设置</span>
              </button>
            </>
          )}
          {section ? (
            <IconButton label="关闭设置 (Esc)" icon={X} onClick={() => navigate(null)} />
          ) : (
            hasWork && (
              <IconButton
                label={showPanel ? "收起文件面板 (Ctrl+E)" : "打开文件面板 (Ctrl+E)"}
                icon={PanelRight}
                onClick={() => actions.panel(!state.panel)}
                aria-pressed={showPanel}
              />
            )
          )}
        </div>
      </header>
      {!state.ready ? (
        <main className="bs-splash">
          <Mark size={46} />
          <Busy>{android ? "正在准备手机工具与工作区…" : "正在载入工作区"}</Busy>
        </main>
      ) : (
        <>
          <div className="bs-workbench" hidden={Boolean(section)}>
            {sidebar && narrow && (
              <button
                className="bs-drawer-shade"
                aria-label="关闭工作区列表"
                onClick={() => setExpanded(false)}
              />
            )}
            {sidebar && <Sidebar {...sidebarProps} />}
            <main className="bs-center">
              {hasWork ? <Conversation {...props} /> : <Welcome {...props} />}
            </main>
            {state.panel && hasWork && (
              <>
                {!narrow && (
                  <ResizePanel
                    width={fileWidth}
                    max={maxPanel}
                    onResize={(x) => setRequested(widthWithin(x, maxPanel))}
                  />
                )}
                <FilePanel {...props} />
              </>
            )}
          </div>
          {state.workspacePicker && (
            <WorkspacePicker
              state={state}
              actions={actions}
              initial={{ kind: state.workspacePicker }}
              close={actions.closeWorkspacePicker}
            />
          )}
          {section && (
            <Unsaved.Provider value={dirty.current}>
              <Preferences {...props} section={section} />
            </Unsaved.Provider>
          )}
          {nextPage !== undefined && (
            <Confirm
              title="放弃未保存的编辑？"
              body="离开此页后，未保存的工作区或模板修改将丢失。"
              cancel={() => confirmPage(undefined)}
              confirm={() => {
                selectPage(nextPage)
                confirmPage(undefined)
              }}
              verb="放弃并离开"
            />
          )}
        </>
      )}
      {toast && (
        <div className={`bs-toast ${toast.error ? "warn" : ""}`} role={toast.error ? "alert" : "status"}>
          {toast.error ? <CircleAlert size={18} /> : <Check size={18} />}
          <span>{toast.message}</span>
          {state.approvals.length > 0 && section && (
            <IconButton icon={ArrowRight} label="查看待确认事项" onClick={() => navigate(null)} />
          )}
          <IconButton icon={X} label="关闭消息" onClick={() => ignoreToast(toast)} />
        </div>
      )}
    </div>
  )
}
