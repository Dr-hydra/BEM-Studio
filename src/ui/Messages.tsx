import { memo, useState } from "react"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import {
  ArrowUpRight,
  Brain,
  Check,
  ChevronRight,
  CircleAlert,
  Copy,
  File,
  Image,
  ListChecks,
  Terminal,
} from "lucide-react"
import type { Approval, Detail, Message, StudioActions } from "../model"
import { Busy, IconButton, baseName, Label } from "./common"
import { Mark } from "./Artwork"

function asPath(uri: string) {
  const raw = uri.replace(/^file:\/\//i, "").replace(/^\/([a-z]:)/i, "$1")
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

function openTarget(href: string, actions: StudioActions) {
  if (/^https?:\/\//i.test(href)) actions.external(href)
  else if (/^(?:\/?[a-z]:[\\/]|file:\/\/\/|\/(?!\/)|[^:/\\]+(?:[/\\]|$)|\.{1,2}[/\\])/i.test(href))
    actions.showFile(asPath(href))
  else actions.notify("无法在这个工作区打开链接。", true)
}

function Markdown({ text, actions }: { text: string; actions: StudioActions }) {
  return (
    <div className="bs-md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url) => url}
        components={{
          a({ href, children }) {
            return href ? (
              <button
                type="button"
                className="bs-md-link"
                onClick={() => openTarget(href, actions)}
                title={href}
              >
                {children}
                <ArrowUpRight size={13} />
              </button>
            ) : (
              <>{children}</>
            )
          },
          img({ src, alt }) {
            return typeof src === "string" ? (
              <button
                type="button"
                className="bs-md-link"
                onClick={() => openTarget(src, actions)}
                title={src}
              >
                <Image size={15} /> {alt || baseName(src)}
              </button>
            ) : (
              <>{alt}</>
            )
          },
          table({ children }) {
            return (
              <div className="bs-table-scroll">
                <table>{children}</table>
              </div>
            )
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
}

function FileChips({ paths, show }: { paths?: string[]; show: (path: string) => void }) {
  if (!paths?.length) return null
  return (
    <div className="bs-attachments">
      {paths.map((path) => (
        <button key={path} title={path} className="bs-attachment" onClick={() => show(path)}>
          <File size={14} />
          <span>{baseName(path)}</span>
        </button>
      ))}
    </div>
  )
}

function CopyText({ text, actions }: { text: string; actions: StudioActions }) {
  return (
    <IconButton
      className="bs-copy"
      label="复制消息"
      icon={Copy}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          actions.notify("消息已复制。")
        } catch {
          actions.notify("无法访问剪贴板。请选中文字后复制。", true)
        }
      }}
    />
  )
}

function Expandable({
  message: m,
  actions,
  detail,
}: {
  message: Message
  actions: StudioActions
  detail: Detail
}) {
  const [expanded, setExpanded] = useState(detail === "verbose")
  const summary = m.kind === "summary"
  return (
    <div className={`bs-log ${expanded ? "open" : ""}`}>
      <button onClick={() => setExpanded((x) => !x)} aria-expanded={expanded}>
        {m.running ? <Busy /> : summary ? <Brain size={16} /> : <Terminal size={16} />}
        <span className="bs-overflow">{m.title || (summary ? "推理摘要" : "工具调用")}</span>
        <ChevronRight size={13} />
      </button>
      {expanded && (
        <div className="bs-log-body">
          {summary ? <Markdown actions={actions} text={m.text} /> : <pre>{m.text}</pre>}
          <FileChips paths={m.files} show={actions.showFile} />
        </div>
      )}
    </div>
  )
}

export const MessageRow = memo(function MessageRow({
  message: m,
  detail,
  actions,
}: {
  message: Message
  detail: Detail
  actions: StudioActions
}) {
  if (m.kind === "tool" || m.kind === "summary") {
    if (detail === "compact") return null
    return <Expandable key={detail} message={m} actions={actions} detail={detail} />
  }
  if (m.kind === "notice" || m.kind === "error")
    return (
      <div className={`bs-feedback ${m.kind}`} role={m.kind === "error" ? "alert" : "note"}>
        <CircleAlert size={17} />
        <div>
          {m.title && <strong>{m.title}</strong>}
          <p>{m.text}</p>
        </div>
      </div>
    )
  if (m.kind === "progress")
    return (
      <div className="bs-progress">
        {m.running ? <Busy /> : <Check size={15} />}
        <span>{m.text || m.title}</span>
      </div>
    )
  if (m.kind === "plan")
    return (
      <div className="bs-plan">
        <h4>
          <ListChecks size={16} />
          {m.title || "执行计划"}
        </h4>
        <Markdown text={m.text} actions={actions} />
      </div>
    )

  return (
    <article className={`bs-message ${m.kind}`}>
      {m.kind === "assistant" && (
        <div className="bs-speaker">
          <Mark size={20} />
          BEM STUDIO
        </div>
      )}
      {m.kind === "assistant" ? (
        <Markdown actions={actions} text={m.text} />
      ) : (
        <p className="bs-user-text">{m.text}</p>
      )}
      <FileChips paths={m.files} show={actions.showFile} />
      {!m.running && <CopyText text={m.text} actions={actions} />}
    </article>
  )
})

export function ApprovalBox({
  item,
  actions,
  count,
}: {
  item: Approval
  actions: StudioActions
  count: number
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const list = item.questions || []
  const ready = list.every((q) => answers[q.id]?.trim())
  return (
    <form
      className="bs-approval"
      onSubmit={(e) => {
        e.preventDefault()
        if (ready) actions.answer(item.id, list.length ? answers : true)
      }}
    >
      <div className="bs-section-top">
        <Label>{list.length ? "Questions" : "Approval"}</Label>
        {count > 1 && <span>还有 {count - 1} 项</span>}
      </div>
      <h3>{item.title}</h3>
      {item.detail && <pre>{item.detail}</pre>}
      {list.map((q) => (
        <fieldset key={q.id}>
          <legend>{q.header}</legend>
          <p>{q.question}</p>
          {q.options?.map((o) => (
            <button
              type="button"
              key={o.label}
              className="bs-answer"
              aria-pressed={answers[q.id] === o.label}
              onClick={() => setAnswers({ ...answers, [q.id]: o.label })}
            >
              <strong>{o.label}</strong>
              {o.description && <small>{o.description}</small>}
            </button>
          ))}
          <input
            aria-label={q.question}
            placeholder="输入你的回答"
            value={answers[q.id] || ""}
            onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })}
          />
        </fieldset>
      ))}
      <div className="bs-actions">
        <button type="button" className="bs-btn" onClick={() => actions.answer(item.id, false)}>
          {list.length ? "取消" : "拒绝"}
        </button>
        <button type="submit" className="bs-btn bs-yellow" disabled={!ready}>
          {list.length ? "提交回答" : "允许本次操作"}
        </button>
      </div>
    </form>
  )
}
