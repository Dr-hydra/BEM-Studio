import { useEffect, useRef, useState } from "react"
import { android } from "../mobile"
import { WorkspaceLocation } from "./WorkspaceLocation"
import {
  Archive,
  ArchiveRestore,
  ArrowUpRight,
  ChevronRight,
  Ellipsis,
  Folder,
  FolderOpen,
  FolderPlus,
  GitFork,
  ListFilter,
  MessageSquare,
  MinusCircle,
  Pencil,
  Plus,
  Search,
  SquarePen,
  X,
} from "lucide-react"
import type { Thread, Workspace } from "../model"
import { Busy, Confirm, displayDate, IconButton, Label, Modal, type ViewProps } from "./common"

function ArchiveDialog({
  work,
  actions,
  close,
}: {
  work: Workspace
  actions: ViewProps["actions"]
  close: () => void
}) {
  const [threads, setThreads] = useState<Thread[]>()
  const [pending, setPending] = useState("")
  const [problem, setProblem] = useState("")
  useEffect(() => {
    let active = true
    actions.archived(work.id).then(
      (value) => {
        if (active) setThreads(value)
      },
      (e) => {
        if (active) setProblem(String(e))
      },
    )
    return () => {
      active = false
    }
  }, [work.id])
  async function restore(id: string) {
    setPending(id)
    setProblem("")
    try {
      await actions.restore(work.id, id)
      setThreads(await actions.archived(work.id))
    } catch (e) {
      setProblem(String(e))
    } finally {
      setPending("")
    }
  }
  return (
    <Modal title="已归档对话" subheading="Archive" close={close} large>
      <div className="bs-modal-body bs-archive-body">
        <p className="bs-footnote">{work.name}</p>
        {problem ? (
          <p className="bs-inline-note" role="alert">
            {problem}
          </p>
        ) : !threads ? (
          <Busy>正在读取归档</Busy>
        ) : !threads.length ? (
          <p>这个工作区还没有归档对话。</p>
        ) : null}
        {threads?.map((thread) => (
          <div key={thread.id} className="bs-archive-row">
            <span className="bs-overflow" title={thread.title}>
              {thread.title || "未命名对话"}
            </span>
            <time>{displayDate(thread.updated)}</time>
            <button disabled={Boolean(pending)} className="bs-btn" onClick={() => void restore(thread.id)}>
              <ArchiveRestore size={14} />
              {pending === thread.id ? "正在恢复" : "恢复"}
            </button>
          </div>
        ))}
      </div>
    </Modal>
  )
}
type Edit = { type: "remove" | "archived"; work: Workspace } | { type: "rename" | "archive"; item: Thread }
export function Sidebar({ state, actions }: ViewProps) {
  const [query, setQuery] = useState("")
  const [filter, setFilter] = useState(false)
  const [menu, setMenu] = useState("")
  const [edit, setEdit] = useState<Edit>()
  const [closed, setClosed] = useState<string[]>([])
  const searchRef = useRef<HTMLInputElement>(null)
  const toggle = (id: string) => setMenu(menu === id ? "" : id)
  const close = () => setEdit(undefined)
  const search = query.trim().toLowerCase()
  const list = state.workspaces
    .map((work) =>
      !search || work.name.toLocaleLowerCase().includes(search)
        ? work
        : { ...work, threads: work.threads.filter((t) => t.title.toLocaleLowerCase().includes(search)) },
    )
    .filter((work, i) => !search || work === state.workspaces[i] || work.threads.length)
  return (
    <nav className="bs-sidebar" aria-label="工作区与对话">
      <div className="bs-sidebar-intro">
        <button
          className="bs-btn bs-black bs-new-thread"
          disabled={state.busy}
          onClick={() => (state.workspace ? actions.newThread() : void actions.openWorkspace())}
        >
          <SquarePen size={17} />
          {state.workspace ? "新建对话" : "打开工作区"}
          <kbd>{state.workspace ? "Ctrl N" : "Ctrl O"}</kbd>
        </button>
        {android && state.workspace && (
          <div className="bs-workspace-direct">
            <WorkspaceLocation state={state} actions={actions} work={state.workspace} />
          </div>
        )}
        <div className="bs-section-top">
          <div className="bs-work-title">
            <Label>WORKSPACES</Label>
            <strong>工作区</strong>
          </div>
          <IconButton
            label={filter ? "关闭搜索" : "搜索工作区和对话"}
            icon={filter ? X : Search}
            onClick={() => {
              setFilter(!filter)
              setQuery("")
              if (!filter) requestAnimationFrame(() => searchRef.current?.focus())
            }}
          />
          <IconButton
            icon={Plus}
            disabled={state.busy}
            label="添加工作区"
            onClick={() => toggle("open-work")}
          />
        </div>
        {menu === "open-work" && (
          <div className="bs-side-actions">
            <button
              onClick={() => {
                setMenu("")
                void actions.openWorkspace()
              }}
            >
              <FolderOpen />
              {android ? "打开工作区" : "打开已有文件夹"}
            </button>
            <button
              onClick={() => {
                setMenu("")
                void actions.openWorkspace(true)
              }}
            >
              <FolderPlus />
              新建工作区
            </button>
          </div>
        )}
        {filter && (
          <div className="bs-search">
            <ListFilter size={15} />
            <input
              ref={searchRef}
              aria-label="搜索工作区和对话"
              placeholder="工作区或对话名称"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setFilter(false)
                  setQuery("")
                }
              }}
            />
          </div>
        )}
      </div>
      <div
        className="bs-sidebar-scroll"
        onKeyDown={(e) => {
          if (e.key === "Escape") setMenu("")
        }}
      >
        {!list.length && <p className="bs-sidebar-empty">没有匹配的工作区或对话。</p>}
        {list.map((work) => {
          const selected = state.workspace?.id === work.id
          const expanded = !closed.includes(work.id) || Boolean(search)
          const workOpts = menu === work.id
          return (
            <div key={work.id} className={`bs-work-group ${selected ? "current" : ""}`}>
              <div className="bs-work-row">
                <IconButton
                  label={expanded ? "折叠" + work.name : "展开" + work.name}
                  icon={ChevronRight}
                  aria-expanded={expanded}
                  className="bs-work-fold"
                  onClick={() =>
                    setClosed((xs) =>
                      xs.includes(work.id) ? xs.filter((x) => x !== work.id) : [...xs, work.id],
                    )
                  }
                />
                <button
                  title={work.path}
                  disabled={state.busy && !selected}
                  className="bs-work-pick"
                  onClick={() => {
                    setClosed((xs) => xs.filter((x) => x !== work.id))
                    setMenu("")
                    if (!selected) actions.selectWorkspace(work.id)
                  }}
                  aria-current={selected ? "location" : undefined}
                >
                  {selected ? <FolderOpen size={16} /> : <Folder size={16} />}
                  <b>{work.name}</b>
                </button>
                <IconButton
                  label={work.name + " 的更多操作"}
                  icon={Ellipsis}
                  aria-expanded={workOpts}
                  className="bs-row-more"
                  onClick={() => toggle(work.id)}
                />
              </div>
              {workOpts && (
                <div className="bs-side-actions">
                  {android && !selected && <WorkspaceLocation state={state} actions={actions} work={work} />}
                  <button
                    onClick={() => {
                      setMenu("")
                      actions.reveal(work.path)
                    }}
                  >
                    <ArrowUpRight />
                    {android ? "导出工作区 ZIP" : "在资源管理器中打开"}
                  </button>
                  <button
                    disabled={state.busy}
                    onClick={() => {
                      setMenu("")
                      setEdit({ type: "archived", work })
                    }}
                  >
                    <Archive />
                    已归档对话
                  </button>
                  <button
                    disabled={state.busy}
                    onClick={() => {
                      setMenu("")
                      setEdit({ type: "remove", work })
                    }}
                  >
                    <MinusCircle />
                    移出工作区列表
                  </button>
                </div>
              )}
              {expanded && (
                <div className="bs-thread-list">
                  {!work.threads.length && <p className="bs-sidebar-empty">新对话会保存在这里。</p>}
                  {work.threads.map((item) => {
                    const current = selected && state.thread?.id === item.id
                    const active = menu === item.id
                    return (
                      <div key={item.id}>
                        <div className={`bs-thread-row ${current ? "current" : ""}`}>
                          <button
                            className="bs-thread"
                            disabled={state.busy && !current}
                            title={item.title}
                            aria-current={current ? "page" : undefined}
                            onClick={() => {
                              setMenu("")
                              if (!current) actions.selectThread(item.id)
                            }}
                          >
                            <MessageSquare size={13} />
                            <span>{item.title || "未命名对话"}</span>
                            <time>{displayDate(item.updated)}</time>
                          </button>
                          {selected && (
                            <IconButton
                              label={(item.title || "未命名对话") + " 的更多操作"}
                              icon={Ellipsis}
                              className="bs-row-more"
                              aria-expanded={active}
                              onClick={() => toggle(item.id)}
                            />
                          )}
                        </div>
                        {active && selected && (
                          <div className="bs-side-actions">
                            <button
                              onClick={() => {
                                setMenu("")
                                setEdit({ type: "rename", item })
                              }}
                            >
                              <Pencil />
                              重命名
                            </button>
                            {current && (
                              <button
                                disabled={state.busy}
                                onClick={() => {
                                  setMenu("")
                                  void actions.forkThread()
                                }}
                              >
                                <GitFork />
                                创建分支
                              </button>
                            )}
                            <button
                              disabled={state.busy}
                              onClick={() => {
                                setMenu("")
                                setEdit({ type: "archive", item })
                              }}
                            >
                              <Archive />
                              归档
                            </button>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>
      {edit?.type === "archived" && <ArchiveDialog work={edit.work} actions={actions} close={close} />}
      {edit?.type === "remove" && (
        <Confirm
          title="移出工作区列表？"
          body={<>本地文件夹「{edit.work.name}」及其中的文件会保留在原位置。</>}
          cancel={close}
          confirm={() => {
            close()
            void actions.forgetWorkspace(edit.work.id)
          }}
          verb="移出列表"
        />
      )}
      {edit?.type === "archive" && (
        <Confirm
          title="归档对话？"
          body={<>「{edit.item.title}」将从工作区的对话列表中隐藏。</>}
          cancel={close}
          confirm={() => {
            close()
            void actions.archiveThread(edit.item.id)
          }}
          verb="归档"
        />
      )}
      {edit?.type === "rename" && (
        <Modal title="重命名对话" close={close}>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const title = String(new FormData(e.currentTarget).get("name") || "").trim()
              if (title) {
                close()
                void actions.renameThread(edit.item.id, title)
              }
            }}
          >
            <div className="bs-modal-body">
              <input
                name="name"
                aria-label="对话名称"
                defaultValue={edit.item.title}
                required
                autoFocus
                onFocus={(e) => e.target.select()}
              />
            </div>
            <div className="bs-actions bs-modal-foot">
              <button className="bs-btn" type="button" onClick={close}>
                取消
              </button>
              <button className="bs-btn bs-black">保存</button>
            </div>
          </form>
        </Modal>
      )}
    </nav>
  )
}
