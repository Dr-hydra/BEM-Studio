import { useEffect, useLayoutEffect, useRef, useState } from "react"
import {
  ArrowUp,
  AtSign,
  Bot,
  Box,
  ChevronDown,
  Command,
  File,
  FileCheck2,
  FolderOpen,
  GitFork,
  Infinity as Continuous,
  LockKeyhole,
  Paperclip,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  X,
} from "lucide-react"
import type { Access, StudioProps } from "../model"
import { android } from "../mobile"
import {
  baseName,
  Confirm,
  details,
  efforts,
  IconButton,
  Label,
  MenuOption,
  modes,
  Popup,
  Select,
  Switch,
  type ViewProps,
} from "./common"

const accessChoices = {
  ask: {
    label: "按需审批",
    icon: ShieldCheck,
    hint: android
      ? "使用工程和 Blender 工具，写入前按提示确认。通用终端关闭。"
      : "在工作区沙箱内写入。需要审批时，由你确认。",
  },
  auto: {
    label: "自动审批",
    icon: Bot,
    hint: android
      ? "由 Codex 审查适用的请求。工具仍可能请你确认，通用终端关闭。可能产生额外费用。"
      : "在工作区沙箱内写入。Codex 审查代理独立审批，部分请求仍需你确认。可能产生额外请求和费用。",
  },
  full: {
    label: "完全访问",
    icon: ShieldAlert,
    hint: "允许访问工作区外的文件、执行命令和联网，无需逐次确认。仅本次对话有效。",
  },
}

function AccessPicker({ state, actions }: StudioProps) {
  const [confirming, setConfirming] = useState(false)
  const plan = state.settings.mode === "plan"
  const locked = state.busy || plan
  const { icon: Icon, label } = plan ? { icon: LockKeyhole, label: "只读" } : accessChoices[state.access]
  const caption = plan
    ? "规划模式只读"
    : state.busy
      ? `${label}，任务结束后可切换`
      : `审批权限，当前为${label}`
  return (
    <>
      <Popup
        label={caption}
        top
        end
        disabled={locked}
        className={`bs-access-button${!plan && state.access === "full" ? " full" : ""}`}
        trigger={
          <>
            <Icon size={15} />
            {label}
            {!locked && <ChevronDown size={13} />}
          </>
        }
        panelClass="bs-access-menu"
      >
        {(close) =>
          (Object.keys(accessChoices) as Access[]).map((access) => {
            const item = accessChoices[access]
            return (
              <MenuOption
                key={access}
                icon={item.icon}
                active={state.access === access}
                disabled={locked}
                onClick={() => {
                  close()
                  if (locked || access === state.access) return
                  if (access === "full") setConfirming(true)
                  else actions.setAccess(access)
                }}
              >
                <span>
                  <strong>{item.label}</strong>
                  <small>{item.hint}</small>
                </span>
              </MenuOption>
            )
          })
        }
      </Popup>
      {confirming && !locked && (
        <Confirm
          title="允许本次对话完全访问？"
          body={
            <>
              <p>
                {android
                  ? "Codex 可在 Studio 的 Linux 环境内直接运行命令、联网和修改文件，包括当前工程之外的运行数据。Linux 环境不提供独立的命令沙箱。"
                  : "Codex 将在当前系统用户权限下执行命令、联网，也可以读取、修改或删除工作区外的文件，无需逐次审批。"}
              </p>
              <p className="bs-inline-note">
                仅在信任当前任务和素材时开启。切换对话或重启 Studio 后，完全访问将失效。
              </p>
            </>
          }
          verb="允许完全访问"
          cancel={() => setConfirming(false)}
          confirm={() => {
            setConfirming(false)
            actions.setAccess("full")
          }}
        />
      )}
    </>
  )
}

function UsageInfo({ state, actions }: StudioProps) {
  const { usage: u } = state
  if (!u) return null
  const pct = u.limit > 0 ? Math.max(0, Math.min(100, Math.round((u.used * 100) / u.limit))) : null
  return (
    <Popup
      label="上下文与用量"
      className="bs-link bs-usage-trigger"
      end
      top
      trigger={
        <>
          <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden>
            <circle cx="10" cy="10" r="8" stroke="var(--line)" strokeWidth="3" fill="none" />
            <circle
              cx="10"
              cy="10"
              r="8"
              stroke="currentColor"
              strokeWidth="3"
              fill="none"
              pathLength="100"
              transform="rotate(-90 10 10)"
              strokeDasharray={`${pct ?? 0} 100`}
            />
          </svg>
          {pct === null ? u.used.toLocaleString() : `${pct}%`}
        </>
      }
      panelClass="bs-usage-pop"
    >
      {(close) => (
        <>
          <strong>上下文与用量</strong>
          <dl className="bs-facts">
            <div>
              <dt>上下文</dt>
              <dd>
                {u.used.toLocaleString()} / {u.limit > 0 ? u.limit.toLocaleString() : "未设置上限"}
              </dd>
            </div>
            <div>
              <dt>输入</dt>
              <dd>{u.input.toLocaleString()}</dd>
            </div>
            <div>
              <dt>输出</dt>
              <dd>{u.output.toLocaleString()}</dd>
            </div>
            <div>
              <dt>合计</dt>
              <dd>{u.total.toLocaleString()} Tokens</dd>
            </div>
            {u.cost != null && (
              <div>
                <dt>估算费用</dt>
                <dd>$ {u.cost.toFixed(4)}</dd>
              </div>
            )}
          </dl>
          <button
            className="bs-btn"
            disabled={!state.thread || state.busy}
            onClick={() => {
              close()
              actions.compact()
            }}
          >
            压缩上下文
          </button>
        </>
      )}
    </Popup>
  )
}

type Suggestion = { kind: "file" | "skill" | "command"; label: string; detail: string; run: () => void }
type Delivery = { source: string; workspace?: string; newThread: boolean; text: string; sent?: boolean }

// New conversations acquire an ID during the first send. Keep the pending draft attached
// to that send until the controller resolves it, including a failed start or an edit in flight.
function useDraft({ state, actions }: StudioProps) {
  const [drafts, setDrafts] = useState(() => new Map<string, string>())
  const [delivery, setDelivery] = useState<Delivery>()
  const workspace = state.workspace?.id
  const session = JSON.stringify([workspace, state.thread?.id])
  const current = delivery?.newThread && delivery.workspace === workspace ? delivery.source : session
  const draft = drafts.get(current) ?? ""
  function setDraft(value: string) {
    setDrafts((old) => {
      const next = new Map(old)
      if (value) next.set(current, value)
      else next.delete(current)
      return next
    })
  }
  useLayoutEffect(() => {
    if (delivery?.sent === undefined) return
    setDrafts((old) => {
      const text = old.get(delivery.source)
      const next = new Map(old)
      next.delete(delivery.source)
      if (text && (!delivery.sent || text !== delivery.text)) {
        next.set(delivery.newThread && delivery.workspace === workspace ? session : delivery.source, text)
      }
      return next
    })
    setDelivery(undefined)
  }, [delivery, workspace, session])
  async function deliver() {
    const item = { source: current, workspace, newThread: !state.thread, text: draft }
    setDelivery(item)
    let sent = false
    try {
      sent = await actions.send(draft.trim())
    } finally {
      setDelivery({ ...item, sent })
    }
  }
  return { draft, setDraft, deliver, pending: !!delivery, session }
}

export function Composer({ state, actions, navigate, isNew }: { isNew: boolean } & ViewProps) {
  const input = useRef<HTMLTextAreaElement>(null)
  const choices = useRef<HTMLDivElement>(null)
  const { draft, setDraft, deliver, pending, session } = useDraft({ state, actions })
  const [cursor, setCursor] = useState(0)
  const [menu, setMenu] = useState(false)
  const [selection, setSelection] = useState(0)
  useEffect(() => {
    setMenu(false)
    setSelection(0)
  }, [session])
  const { settings: s, busy } = state
  const clause = menu && /(?:^|\s)([@/])([^\s/@]*)$/.exec(draft.slice(0, cursor))
  const hasMessage = draft.trim() !== "" || !!state.attachments.length
  const canSend = hasMessage && !pending && state.approvals.length === 0
  const selected = state.settings.model
  const models = Array.from(new Set([...(selected ? [selected] : []), ...state.allModels])).filter(Boolean)

  function insert(text: string, start?: number, end?: number) {
    const editor = input.current
    if (!editor) return
    const at = start ?? editor.selectionStart,
      until = end ?? editor.selectionEnd
    const content = draft.slice(0, at) + text + draft.slice(until)
    setDraft(content)
    setSelection(0)
    setCursor(at + text.length)
    setMenu(text.endsWith("/") || text.endsWith("@"))
    requestAnimationFrame(() => {
      editor.focus()
      editor.setSelectionRange(at + text.length, at + text.length)
    })
  }
  function openMenu(char: string) {
    const text = input.current?.value ?? ""
    const before = text.slice(0, input.current?.selectionStart ?? text.length)
    const prefix = before && !/\s$/.test(before) ? " " : ""
    insert(prefix + char)
  }
  const results: Suggestion[] = []
  if (clause) {
    const q = clause[2].toLowerCase(),
      start = cursor - q.length - 1
    const add = (candidate: Suggestion) => {
      if (
        !q ||
        candidate.label.toLocaleLowerCase().includes(q) ||
        candidate.detail.toLocaleLowerCase().includes(q)
      )
        results.push(candidate)
    }
    if (clause[1] === "/") {
      const commands: [string, string, () => void][] = [
        ["extensions", "管理 Skills 与 MCP", () => navigate("extensions")],
        ["settings", "对话和模型设置", () => navigate("model")],
        ...(state.thread && !busy
          ? ([
              ["compact", "压缩本轮上下文", () => actions.compact()],
              ["fork", "从当前对话创建分支", () => void actions.forkThread()],
            ] as [string, string, () => void][])
          : []),
      ]
      const skills = state.extensions.filter((x) => x.kind === "skill" && x.enabled && x.installed)
      for (const skill of skills)
        add({
          kind: "skill",
          label: skill.name,
          detail: skill.description,
          run: () => insert(`$${skill.name} `, start, cursor),
        })
      for (const [label, detail, run] of commands)
        add({
          kind: "command",
          label,
          detail,
          run: () => {
            insert("", start, cursor)
            run()
          },
        })
    } else {
      for (const item of state.entries)
        if (!item.dir)
          add({
            kind: "file",
            label: item.name,
            detail: item.path,
            run: () => {
              insert("", start, cursor)
              void actions.attach([item.path])
            },
          })
      add({
        kind: "command",
        label: "选择其他文件",
        detail: "从本地选择",
        run: () => {
          insert("", start, cursor)
          void actions.attach()
        },
      })
    }
  }
  const selectedChoice = Math.min(selection, results.length - 1)
  useLayoutEffect(() => {
    const editor = input.current
    if (!editor) return
    editor.style.height = "auto"
    editor.style.height = `${editor.scrollHeight}px`
  }, [draft, isNew])
  useEffect(() => {
    choices.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" })
  }, [selection, clause && clause[2]])
  useEffect(() => {
    const focus = (e: KeyboardEvent) => {
      if (
        e.key.toLowerCase() === "l" &&
        (e.ctrlKey || e.metaKey) &&
        input.current?.offsetParent &&
        !document.querySelector("dialog[open]")
      ) {
        e.preventDefault()
        input.current.focus()
      }
    }
    window.addEventListener("keydown", focus)
    return () => window.removeEventListener("keydown", focus)
  }, [])
  async function submit() {
    if (!canSend) return
    setMenu(false)
    await deliver()
  }
  return (
    <div className="bs-input-wrap">
      <div className="bs-compose">
        {state.attachments.length > 0 && (
          <div className="bs-attachments">
            {state.attachments.map((path) => (
              <span className="bs-attachment" key={path}>
                <File size={14} />
                <button className="bs-overflow" title={path} onClick={() => actions.showFile(path)}>
                  {baseName(path)}
                </button>
                <IconButton icon={X} label={`移除 ${baseName(path)}`} onClick={() => actions.detach(path)} />
              </span>
            ))}
          </div>
        )}
        {clause && results.length > 0 && (
          <div
            className="bs-suggestions"
            id="bs-suggestions"
            role="listbox"
            aria-label={clause[1] === "/" ? "技能和命令" : "当前目录文件"}
            ref={choices}
          >
            {results.slice(0, 80).map(({ label, detail, run, kind }, i) => (
              <button
                role="option"
                id={`bs-option-${i}`}
                key={`${kind}-${label}-${i}`}
                aria-selected={selectedChoice === i}
                onMouseDown={(e) => e.preventDefault()}
                onClick={run}
                tabIndex={-1}
              >
                {kind === "skill" ? (
                  <Box size={15} />
                ) : kind === "file" ? (
                  <File size={15} />
                ) : (
                  <Command size={15} />
                )}
                <strong>{label}</strong>
                <small className="bs-overflow">{detail}</small>
              </button>
            ))}
          </div>
        )}
        <textarea
          aria-label="输入制作需求"
          aria-controls={clause && results.length ? "bs-suggestions" : undefined}
          aria-activedescendant={clause && results.length ? `bs-option-${selectedChoice}` : undefined}
          ref={input}
          placeholder={busy ? "追加指令或补充要求…" : "描述制作需求，输入 / 调用技能，@ 引用文件…"}
          rows={1}
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value)
            setCursor(e.target.selectionStart)
            setSelection(0)
            setMenu(true)
          }}
          onSelect={(e) => setCursor(e.currentTarget.selectionStart)}
          onBlur={() => setMenu(false)}
          onPaste={(e) => {
            const found = [...e.clipboardData.files].find((f) => f.type.startsWith("image/"))
            if (found) {
              e.preventDefault()
              void actions.paste(found)
            }
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
            if (clause && results.length) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                const count = Math.min(80, results.length)
                setSelection((selectedChoice + count + (e.key === "ArrowUp" ? -1 : 1)) % count)
                e.preventDefault()
                return
              }
              if (e.key === "Escape") {
                e.preventDefault()
                e.stopPropagation()
                setMenu(false)
                return
              }
              if ((e.key === "Enter" && !e.shiftKey && !e.ctrlKey) || e.key === "Tab") {
                e.preventDefault()
                results[selectedChoice].run()
                return
              }
            }
            if (e.key === "Enter" && !e.shiftKey && !e.repeat && (!android || e.ctrlKey)) {
              e.preventDefault()
              void submit()
            }
          }}
        />
        <div className="bs-compose-tools">
          <IconButton icon={Paperclip} label="添加本地文件" onClick={() => void actions.attach()} />
          <IconButton icon={AtSign} label="引用当前目录文件" onClick={() => openMenu("@")} />
          <button
            className="bs-icon bs-slash"
            title="选择技能或快捷命令"
            aria-label="选择技能或快捷命令"
            onClick={() => openMenu("/")}
          >
            /
          </button>
          <span className="bs-separator" />
          <Select
            label="工作模式"
            className="bs-compose-mode"
            options={modes}
            value={s.mode}
            disabled={busy}
            change={(mode) => actions.patch({ mode })}
          />
          <Popup
            label="持续工作模式"
            className={`bs-icon bs-persistent ${s.persistent ? "active" : ""}`}
            trigger={<Continuous size={18} />}
            top
            panelClass="bs-continuous"
          >
            <div className="bs-section-top">
              <b>持续工作模式</b>
              <Switch
                label="启用持续工作"
                on={s.persistent}
                change={(persistent) => actions.patch({ persistent })}
              />
            </div>
            <small>在既定目标和预算内继续检查、改进，直到完成或需要你决定。</small>
            <button className="bs-link" onClick={() => navigate("model")}>
              设置时间与 Token 预算
            </button>
          </Popup>
          <div className="bs-grow" />
          {busy && <IconButton label="停止任务" className="bs-stop" icon={Square} onClick={actions.stop} />}
          {(!busy || hasMessage) && (
            <IconButton
              icon={ArrowUp}
              className="bs-send"
              label={busy ? "追加指令" : android ? "发送" : "发送 (Enter)"}
              onClick={() => void submit()}
              disabled={!canSend}
            />
          )}
        </div>
      </div>
      <div className="bs-compose-footer">
        <Popup
          label="选择模型"
          top
          className="bs-link bs-model-button"
          trigger={
            <>
              <span className="bs-overflow">{selected || "默认模型"}</span>
              <ChevronDown size={13} />
            </>
          }
          panelClass="bs-model-menu"
        >
          {(close) => (
            <>
              <Label>MODEL</Label>
              {s.provider === "chatgpt" && (
                <MenuOption
                  active={!s.model}
                  onClick={() => {
                    close()
                    actions.patch({ model: "" })
                  }}
                >
                  默认模型
                </MenuOption>
              )}
              {models.map((name) => (
                <MenuOption
                  key={name}
                  active={name === s.model}
                  onClick={() => {
                    close()
                    actions.patch({ model: name })
                  }}
                >
                  {name}
                </MenuOption>
              ))}
              <MenuOption
                icon={Settings2}
                onClick={() => {
                  close()
                  navigate("account")
                }}
              >
                配置模型服务
              </MenuOption>
            </>
          )}
        </Popup>
        <span className="bs-separator" />
        <Select
          label="推理强度"
          className="bs-effort"
          value={s.effort}
          options={efforts}
          change={(effort) => actions.patch({ effort })}
        />
        <div className="bs-grow" />
        <AccessPicker key={`${session}-${busy}-${s.mode}`} state={state} actions={actions} />
        <UsageInfo state={state} actions={actions} />
        <Popup label="对话选项" top end trigger={<SlidersHorizontal size={15} />}>
          {(close) => (
            <>
              <Label>DETAILS</Label>
              {Object.entries(details).map(([k, v]) => (
                <MenuOption
                  key={k}
                  active={s.detail === k}
                  onClick={() => {
                    close()
                    actions.patch({ detail: k as typeof s.detail })
                  }}
                >
                  {v}
                </MenuOption>
              ))}
              <MenuOption
                icon={GitFork}
                disabled={!state.thread || busy}
                onClick={() => {
                  close()
                  void actions.forkThread()
                }}
              >
                创建分支
              </MenuOption>
              <MenuOption
                icon={Settings2}
                onClick={() => {
                  close()
                  navigate("model")
                }}
              >
                模型与对话
              </MenuOption>
            </>
          )}
        </Popup>
      </div>
      {isNew && !busy && (
        <div
          className="bs-starters"
          style={{ visibility: draft || state.attachments.length ? "hidden" : "visible" }}
        >
          <button
            className="bs-starter"
            onClick={() => {
              insert("检查这个 BEM 包的结构和兼容性，并说明需要实机验证的内容。")
              void actions.attach()
            }}
          >
            <FileCheck2 size={15} />
            检查 BEM 包
          </button>
          <button
            className="bs-starter"
            onClick={() => insert("请检查当前工作区的源模型和贴图，制定转换为 BEM 的方案。")}
          >
            <FolderOpen size={15} />
            转换源模型
          </button>
          <button
            className="bs-starter"
            onClick={() => insert("在 Blender 中检查当前模型的网格、UV、骨骼与权重。")}
          >
            <Box size={15} />
            检查 Blender 场景
          </button>
        </div>
      )}
    </div>
  )
}
