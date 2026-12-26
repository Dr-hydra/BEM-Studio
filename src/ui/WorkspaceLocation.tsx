import { useEffect, useState } from "react"
import {
  ArrowRight,
  Download,
  FolderOpen,
  FolderPlus,
  FolderSync,
  HardDrive,
  Link2,
  Unlink,
  Upload,
} from "lucide-react"
import { mobile } from "../mobile"
import type { StudioProps, Workspace } from "../model"
import { Busy, bytes, IconButton, Modal, Switch } from "./common"
import "./WorkspaceLocation.css"

type Mode = "private" | "new" | "connect" | "copy" | "resume" | "bind" | "pull" | "push" | "unlink"
type Location = { path: string; name: string; phone: string; read: boolean; write: boolean }
type Progress = { copied: number; skipped: number; bytes: number; file: string }
type Result = Location & Partial<Progress> & { id?: string; warning?: string }
type Picker = { kind: "create" | "open" } | { kind: "manage"; workspace: Workspace }

const working: Record<Mode, string> = {
  private: "正在创建工作区",
  new: "请选择手机上的父目录",
  connect: "正在打开手机文件夹",
  copy: "正在导入副本",
  resume: "正在打开工作区",
  bind: "正在关联目录",
  pull: "正在从手机补入文件",
  push: "正在将新增文件保存到手机",
  unlink: "正在解除关联",
}

export function WorkspaceLocation({ state, actions, work }: { work?: Workspace } & StudioProps) {
  const [show, setShow] = useState(false)
  const current = work ?? state.workspace
  if (!current) return null
  return (
    <>
      {work ? (
        <button onClick={() => setShow(true)}>
          <FolderSync />
          手机目录与同步
        </button>
      ) : (
        <IconButton label="工作区位置与同步" icon={FolderSync} onClick={() => setShow(true)} />
      )}
      {show && (
        <WorkspacePicker
          state={state}
          actions={actions}
          initial={{ kind: "manage", workspace: current }}
          close={() => setShow(false)}
        />
      )}
    </>
  )
}

export function WorkspacePicker({
  state,
  actions,
  initial,
  close,
}: StudioProps & { initial: Picker; close: () => void }) {
  const [kind, setKind] = useState(initial.kind)
  const [name, setName] = useState("")
  const [library, setLibrary] = useState<Location[]>()
  const [location, setLocation] = useState<Location>()
  const [copyExisting, setCopyExisting] = useState(true)
  const [job, setJob] = useState<{ code: string; mode: Mode }>()
  const [progress, setProgress] = useState<Progress>()
  const [stopping, setStopping] = useState(false)
  const [notice, setNotice] = useState("")
  const [error, setError] = useState("")
  const [unlinking, setUnlinking] = useState(false)
  const work = initial.kind === "manage" ? initial.workspace : undefined
  const busy = !!job || state.busy
  useEffect(() => {
    let active = true
    if (kind === "open")
      void mobile<Location[]>("workspace", { mode: "library" })
        .then((rows) => {
          if (active) setLibrary(rows)
        })
        .catch((e) => {
          if (active) setError(String(e))
        })
    if (work)
      void mobile<Location>("workspace", { mode: "location" }, work.id)
        .then((info) => {
          if (active) setLocation(info)
        })
        .catch((e) => {
          if (active) setError(String(e))
        })
    return () => {
      active = false
    }
  }, [kind, work?.id])
  useEffect(() => {
    if (!job || !["connect", "copy", "pull", "push"].includes(job.mode)) return
    let current = true
    let timer: ReturnType<typeof setTimeout>
    const poll = () => {
      void mobile<Progress | null>("workspace", { mode: "progress", job: job.code })
        .then((p) => {
          if (p && current) setProgress(p)
        })
        .catch(() => {})
        .finally(() => {
          if (current) timer = setTimeout(poll, 450)
        })
    }
    poll()
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [job])
  async function stop() {
    if (!job || !progress || stopping) return
    setStopping(true)
    try {
      await mobile("workspace", { mode: "cancel", job: job.code })
    } catch (e) {
      setStopping(false)
      setError(String(e))
    }
  }
  async function run(mode: Mode, params: Record<string, string> = {}) {
    if (busy) return
    const code = String(Date.now())
    setError("")
    setNotice("")
    setProgress(undefined)
    setStopping(false)
    setUnlinking(false)
    setJob({ code, mode })
    try {
      const res = await mobile<Result | null>("workspace", { mode, job: code, ...params }, work?.id)
      if (!res) return
      const report =
        res.copied == null
          ? ""
          : `已复制 ${res.copied} 个文件（${bytes(res.bytes ?? 0)}）${res.skipped ? `，跳过 ${res.skipped} 个同名项` : ""}`
      if (res.id) {
        actions.selectWorkspace(res.id)
        const summary = res.warning || report || (res.phone ? `已关联 ${res.phone}` : "")
        if (summary) actions.notify(summary, !!res.warning)
        close()
      } else {
        setLocation(res)
        setError(res.warning ?? "")
        setNotice(
          report ||
            (mode === "unlink"
              ? "已解除关联，原文件和工作区均保留。"
              : "已关联目录，可手动补入或写出新增文件。"),
        )
        if (mode === "pull" && state.panel && state.workspace?.id === work?.id)
          await actions.browse(state.directory)
      }
    } catch (e) {
      setError(String(e))
    } finally {
      setJob(undefined)
      setProgress(undefined)
    }
  }
  function switchTab(next: "open" | "create") {
    setError("")
    setNotice("")
    setKind(next)
  }
  const ranks = new Map(state.workspaces.map((w, i) => [w.path, i]))
  const ordered = library
    ?.slice()
    .sort((a, b) => (ranks.get(a.path) ?? Infinity) - (ranks.get(b.path) ?? Infinity))
  const title = kind === "open" ? "打开工作区" : kind === "create" ? "新建工作区" : "位置与同步"
  return (
    <Modal
      title={title}
      subheading="Workspace"
      close={() => {
        if (!job) close()
        else void stop()
      }}
    >
      <div className="bs-modal-body bs-workspace-picker">
        {!job && kind === "create" && (
          <>
            <label>
              工作区名称
              <input
                placeholder="BEM 工作区"
                value={name}
                disabled={busy}
                onChange={(e) => setName(e.target.value)}
                enterKeyHint="done"
              />
            </label>
            <button className="bs-btn bs-yellow" disabled={busy} onClick={() => void run("new", { name })}>
              <FolderPlus size={17} />
              选择位置并新建
            </button>
            <p>
              选择手机上的父目录后，Studio
              会在这里新建同名文件夹并关联工作区。编辑保存在应用内，使用「手机目录与同步」把新增文件写回手机。
            </p>
            <button className="bs-btn" disabled={busy} onClick={() => void run("private", { name })}>
              <HardDrive size={17} />
              仅在应用内新建
            </button>
            <p>无需选择手机目录。以后可随时关联，卸载应用前请导出工程。</p>
            <button className="bs-link" disabled={busy} onClick={() => switchTab("open")}>
              打开已有工作区 <ArrowRight size={15} />
            </button>
          </>
        )}
        {!job && kind === "open" && (
          <>
            <button
              className="bs-btn bs-yellow"
              disabled={busy}
              onClick={() => void run("connect", { importFiles: copyExisting ? "yes" : "no" })}
            >
              <FolderOpen size={17} />
              选择手机文件夹
            </button>
            <div className="bs-workspace-toggle">
              <strong>补入已有文件</strong>
              <Switch label="补入已有文件" on={copyExisting} disabled={busy} change={setCopyExisting} />
            </div>
            <p>
              {copyExisting
                ? "首次把文件复制到应用内。再次选择同一目录会恢复原工作区，只补入缺少的文件。"
                : "只记住目录，不复制内容。大型工程可以稍后单独引用素材。"}
            </p>
            <p>
              编辑保存在应用内，新增成果可手动写回。请选具体文件夹，系统可能不允许直接选择存储根目录或下载根目录。
            </p>
            <div className="bs-workspace-links">
              <button className="bs-link" disabled={busy} onClick={() => void run("copy")}>
                导入独立副本
              </button>
              <button className="bs-link" disabled={busy} onClick={() => switchTab("create")}>
                新建工作区 <ArrowRight size={15} />
              </button>
            </div>
            {ordered && ordered.length > 0 && (
              <section>
                <strong>本机工作区</strong>
                <div className="bs-workspace-library">
                  {ordered.map((row) => (
                    <button
                      key={row.path}
                      disabled={busy}
                      onClick={() => void run("resume", { name: row.name })}
                    >
                      <span>
                        <b>{row.name}</b>
                        <small>{row.phone || "仅保存在应用内"}</small>
                      </span>
                      <ArrowRight size={16} />
                    </button>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
        {!job && kind === "manage" && work && (
          <>
            <div className="bs-workspace-path">
              <strong>应用内工作目录</strong>
              <span>{work.path}</span>
            </div>
            {location?.phone && (
              <>
                <div className="bs-workspace-path">
                  <strong>手机目录</strong>
                  <span>{location.phone}</span>
                </div>
                {!location.read && (
                  <p role="alert">原授权已失效。重新选择同一目录即可恢复关联，应用内文件仍然可用。</p>
                )}
                {location.read && !location.write && <p>当前目录只有读取权限。</p>}
                <p>
                  手动同步只添加目标目录中缺少的文件。双方的同名文件都不会被覆盖，修改后请用新版本名保存。
                </p>
                <button
                  className="bs-btn bs-yellow"
                  disabled={busy || !location.write}
                  onClick={() => void run("push")}
                >
                  <Upload size={16} />
                  写出新增文件到手机
                </button>
                <button className="bs-btn" disabled={busy || !location.read} onClick={() => void run("pull")}>
                  <Download size={16} />
                  补入手机新增文件
                </button>
              </>
            )}
            {location && !location.phone && (
              <p>
                当前仅保存在 Studio 内。关联已有文件夹后，可以双向补入新增文件。关联本身不会改动手机上的文件。
              </p>
            )}
            {location && (
              <button className="bs-btn bs-black" disabled={busy} onClick={() => void run("bind")}>
                <Link2 size={16} />
                {!location.phone
                  ? "关联手机目录"
                  : !location.read || !location.write
                    ? "重新授权手机目录"
                    : "重新选择手机目录"}
              </button>
            )}
            <div className="bs-workspace-links">
              <button className="bs-link" disabled={busy} onClick={() => actions.reveal(work.path)}>
                导出工作区 ZIP
              </button>
              {location?.phone && (
                <button className="bs-link" disabled={busy} onClick={() => setUnlinking(true)}>
                  <Unlink size={15} />
                  解除关联
                </button>
              )}
            </div>
            {unlinking && (
              <div className="bs-inline-note">
                <p>解除关联会保留两边的文件和当前对话。确定继续？</p>
                <div className="bs-workspace-links">
                  <button className="bs-link" onClick={() => setUnlinking(false)}>
                    取消
                  </button>
                  <button className="bs-btn" onClick={() => void run("unlink")}>
                    确定解除
                  </button>
                </div>
              </div>
            )}
          </>
        )}
        {job && (
          <div className="bs-inline-note" role="status">
            <Busy>{stopping ? "正在停止复制" : progress ? "正在复制新增文件" : working[job.mode]}</Busy>
            {progress && (
              <>
                <p>
                  {progress.copied} 个文件 · {bytes(progress.bytes)}
                  {progress.skipped > 0 && ` · 跳过 ${progress.skipped} 项`}
                  <br />
                  {progress.file}
                </p>
                <button className="bs-link" onClick={() => void stop()} disabled={stopping}>
                  停止复制
                </button>
              </>
            )}
          </div>
        )}
        {notice && (
          <div className="bs-inline-note" role="status">
            {notice}
          </div>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  )
}
