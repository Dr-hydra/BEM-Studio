import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type ButtonHTMLAttributes,
  type CSSProperties,
} from "react"
import { ChevronDown, Check, LoaderCircle, X, type LucideIcon } from "lucide-react"
import type { StudioProps, StudioState, Mode, Detail } from "../model"

export function Line({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="bs-line">
      <div>
        <strong>{title}</strong>
        {hint && <p>{hint}</p>}
      </div>
      {children}
    </div>
  )
}

export const modes: Record<Mode, string> = { auto: "全托管", collaborate: "协同制作", plan: "规划模式" }
export const details: Record<Detail, string> = { compact: "精简", standard: "标准", verbose: "详细" }
export const efforts = { default: "默认", low: "低", medium: "中", high: "高", xhigh: "极高" }
export const summaries = { auto: "自动", concise: "简洁", detailed: "详细", none: "关闭" }
export const sectionNames = {
  account: "账号与供应商",
  model: "模型与对话",
  tools: "运行环境",
  prompts: "提示词",
  memory: "记忆与经验",
  extensions: "扩展管理",
  about: "关于与更新",
}
export type Section = keyof typeof sectionNames
export type Nav = { navigate: (where: Section | null) => void }
export type ViewProps = StudioProps & Nav

export const Unsaved = createContext<Set<string> | null>(null)
export function useUnsaved(dirty: boolean) {
  const fields = useContext(Unsaved)
  const id = useId()
  useEffect(() => {
    if (!dirty || !fields) return
    fields.add(id)
    return () => {
      fields.delete(id)
    }
  }, [fields, id, dirty])
}

export const baseName = (path: string) =>
  path
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop() || path
export const parentDir = (path: string) => path.replace(/[\\/]+$/, "").replace(/[\\/][^\\/]*$/, "")
export function providerName({ settings, account }: StudioState) {
  if (settings.provider === "chatgpt") return account.loggedIn ? "ChatGPT" : "连接 AI"
  return settings.profiles.find((p) => p.id === settings.provider)?.name || "连接 AI"
}
export function bytes(size: number) {
  let exponent = 0
  while (size >= 1024 && exponent < 4) {
    size /= 1024
    exponent++
  }
  return `${size.toFixed(exponent && size < 100 ? 1 : 0)} ${["B", "KB", "MB", "GB", "TB"][exponent]}`
}
export function displayDate(timestamp: number) {
  if (!timestamp) return ""
  const time = new Date(timestamp < 1e11 ? timestamp * 1000 : timestamp)
  if (Number.isNaN(time.getTime())) return ""
  const today = new Date()
  const date = (n: number) => String(n).padStart(2, "0")
  if (today.toDateString() === time.toDateString())
    return `${date(time.getHours())}:${date(time.getMinutes())}`
  return `${time.getFullYear() !== today.getFullYear() ? time.getFullYear() + "/" : ""}${date(time.getMonth() + 1)}/${date(time.getDate())}`
}

export function IconButton({
  icon: Icon,
  label,
  className = "",
  ...props
}: { icon: LucideIcon; label: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={`bs-icon ${className}`} title={label} aria-label={label} {...props}>
      <Icon size={17} />
    </button>
  )
}

export function Label({ children }: { children: ReactNode }) {
  return (
    <span className="bs-label" lang="en">
      {children}
    </span>
  )
}

export function Switch({
  on,
  change,
  label,
  disabled = false,
}: {
  on: boolean
  change: (next: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      className="bs-switch"
      disabled={disabled}
      aria-label={label}
      aria-checked={on}
      onClick={() => change(!on)}
    >
      <span />
    </button>
  )
}

export function Select<T extends string>({
  label,
  options,
  value,
  change,
  disabled,
  className = "",
}: {
  label: string
  options: Record<T, string>
  value: T
  change: (key: T) => void
  disabled?: boolean
  className?: string
}) {
  return (
    <span className={`bs-select ${className}`}>
      <select
        aria-label={label}
        title={label}
        value={value}
        onChange={(e) => change(e.target.value as T)}
        disabled={disabled}
      >
        {Object.keys(options).map((k) => (
          <option key={k} value={k}>
            {options[k as T]}
          </option>
        ))}
      </select>
      <ChevronDown aria-hidden size={14} />
    </span>
  )
}

export function Busy({ children }: { children?: ReactNode }) {
  return (
    <span className="bs-busy" role="status">
      <LoaderCircle size={16} className="bs-spin" />
      {children}
    </span>
  )
}

export function Modal({
  title,
  children,
  close,
  large = false,
  subheading,
}: {
  title: string
  subheading?: string
  children: ReactNode
  close: () => void
  large?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const id = useId()
  useEffect(() => {
    const element = ref.current!
    element.showModal()
    return () => element.close()
  }, [])
  return (
    <dialog
      className={`bs-modal ${large ? "bs-modal-wide" : ""}`}
      ref={ref}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        const b = e.currentTarget.getBoundingClientRect()
        if (
          e.target === e.currentTarget &&
          (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)
        )
          close()
      }}
    >
      <div className="bs-modal-heading">
        <div>
          {subheading && <Label>{subheading}</Label>}
          <h2 id={id}>{title}</h2>
        </div>
        <IconButton label="关闭" icon={X} onClick={close} />
      </div>
      {children}
    </dialog>
  )
}

export function Confirm({
  title,
  body,
  cancel,
  confirm,
  verb = "确定",
  danger = false,
}: {
  title: string
  body: ReactNode
  cancel: () => void
  confirm: () => void
  verb?: string
  danger?: boolean
}) {
  return (
    <Modal title={title} close={cancel}>
      <div className="bs-modal-body">{body}</div>
      <div className="bs-actions bs-modal-foot">
        <button className="bs-btn" onClick={cancel}>
          取消
        </button>
        <button className={`bs-btn ${danger ? "bs-danger" : "bs-black"}`} onClick={confirm}>
          {verb}
        </button>
      </div>
    </Modal>
  )
}

// Trigger and panel share one root. Escape returns focus without displacing the chat selection on pointer dismiss.
export function Popup({
  label,
  trigger,
  children,
  top = false,
  end = false,
  className = "",
  disabled = false,
  panelClass = "",
}: {
  label: string
  trigger: ReactNode
  children: ReactNode | ((close: () => void) => ReactNode)
  top?: boolean
  end?: boolean
  className?: string
  disabled?: boolean
  panelClass?: string
}) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const id = useId()
  useEffect(() => {
    if (!open) return
    const outer = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener("pointerdown", outer)
    document.addEventListener("focusin", outer)
    return () => {
      document.removeEventListener("pointerdown", outer)
      document.removeEventListener("focusin", outer)
    }
  }, [open])
  return (
    <div
      className="bs-popup"
      ref={root}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          e.stopPropagation()
          setOpen(false)
          button.current?.focus()
        }
      }}
    >
      <button
        type="button"
        className={className || "bs-icon"}
        aria-label={label}
        title={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        ref={button}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        {trigger}
      </button>
      {open && (
        <div
          id={id}
          className={`bs-popup-body ${top ? "above" : ""} ${end ? "anchor-right" : ""} ${panelClass}`}
        >
          {typeof children === "function" ? children(() => setOpen(false)) : children}
        </div>
      )}
    </div>
  )
}

export function MenuOption({
  icon: Icon,
  children,
  onClick,
  active = false,
  disabled = false,
}: {
  icon?: LucideIcon
  children: ReactNode
  onClick: () => void
  active?: boolean
  disabled?: boolean
}) {
  return (
    <button className="bs-menu-option" onClick={onClick} disabled={disabled} aria-pressed={active}>
      {Icon && <Icon size={16} />}
      {children}
      {active && <Check size={15} />}
    </button>
  )
}

export type WidthStyle = CSSProperties & { "--sidebar"?: string; "--panel-width"?: string }
