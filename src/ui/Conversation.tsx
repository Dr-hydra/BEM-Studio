import { useEffect, useLayoutEffect, useRef, useState } from "react"
import { ArrowDown, ArrowRight, FolderOpen } from "lucide-react"
import { Contours, Mark } from "./Artwork"
import { Composer } from "./Composer"
import { ApprovalBox, MessageRow } from "./Messages"
import { android } from "../mobile"
import { Busy, IconButton, Label, type ViewProps } from "./common"

export function Conversation(props: ViewProps) {
  const { state, actions, navigate } = props
  const { workspace, thread, messages, settings, approvals, busy, phase } = state
  const box = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const [bottom, setBottom] = useState(true)
  const url = workspace?.path || ""
  const key = `${workspace?.id}/${thread?.id || "new"}`
  const isNew = !messages.length && !busy && !approvals.length
  const ready =
    settings.provider === "chatgpt"
      ? state.account.loggedIn
      : settings.profiles.some((p) => p.id === settings.provider)
  function jump() {
    if (box.current) box.current.scrollTop = box.current.scrollHeight
    follow.current = true
    setBottom(true)
  }
  useLayoutEffect(() => {
    jump()
  }, [key])
  useLayoutEffect(() => {
    if (follow.current) jump()
  }, [messages, approvals, busy])
  useEffect(() => {
    const area = box.current
    if (!area) return
    const observer = new ResizeObserver(() => {
      if (follow.current) jump()
    })
    observer.observe(area)
    if (area.firstElementChild) observer.observe(area.firstElementChild)
    return () => observer.disconnect()
  }, [isNew])
  return (
    <section className={`bs-chat ${isNew ? "fresh" : ""}`} aria-label="AI 对话">
      {isNew ? (
        <>
          <Contours />
          <div className="bs-new-intro">
            <div className="bs-new-label">
              <Mark size={24} />
              <Label>NEW CONVERSATION</Label>
            </div>
            <h1>想做什么模型？</h1>
            <button
              className="bs-link"
              title={url}
              onClick={() => (android ? actions.panel(true) : actions.reveal(url))}
            >
              <FolderOpen size={15} />
              <span className="bs-overflow">{workspace?.name}</span>
            </button>
          </div>
        </>
      ) : (
        <div className="bs-history-container">
          <div
            ref={box}
            className="bs-history"
            onScroll={(e) => {
              const b = e.currentTarget
              const near = b.scrollHeight - b.scrollTop - b.clientHeight < 80
              follow.current = near
              setBottom(near)
            }}
          >
            <div className="bs-history-inner" role="log" aria-live="off">
              {messages.map((m) =>
                m.kind === "summary" && settings.summary === "none" ? null : (
                  <MessageRow
                    key={m.id}
                    detail={
                      approvals.length && m.running && m.kind === "tool" && settings.detail === "compact"
                        ? "standard"
                        : settings.detail
                    }
                    actions={actions}
                    message={m}
                  />
                ),
              )}
              {busy && !approvals.length && <Busy>{phase || "正在执行"}</Busy>}
            </div>
          </div>
          {!bottom && (
            <IconButton label="跳到最新消息" icon={ArrowDown} onClick={jump} className="bs-scroll-end" />
          )}
        </div>
      )}
      <div className="bs-compose-dock">
        {approvals.length > 0 && (
          <ApprovalBox item={approvals[0]} count={approvals.length} actions={actions} key={approvals[0].id} />
        )}
        {!ready && !busy && (
          <button className="bs-model-hint" onClick={() => navigate("account")}>
            <span>发送前请先登录 ChatGPT 或配置 API 供应商。</span>
            <ArrowRight size={15} />
          </button>
        )}
        <Composer {...props} isNew={isNew} />
      </div>
    </section>
  )
}
