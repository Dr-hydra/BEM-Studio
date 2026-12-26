import { emptyState, defaults } from "./defaults"
import { android } from "./mobile"
import { approval, eventRow, merge, usageFrom, type Event } from "./events"
import type {
  Account,
  BemReport,
  Entry,
  Extension,
  Message,
  Memory,
  Prompts,
  Provider,
  Settings,
  StudioActions,
  StudioState,
  Thread,
  Tool,
  Usage,
  Workspace,
} from "./model"

export type Bridge = <T>(op: string, arg: unknown, wid: string, tid: string) => Promise<T>
type Market = {
  sources: { id: string; name: string; source: string; builtin: boolean; error?: string }[]
  items: (Extension & { sourceId: string; author?: string })[]
}
type Directory = { path: string; entries: Entry[] }
type Trace = { messages: Message[]; usage: Usage | null }
const uid = () => crypto.randomUUID()
const clearFlags = (a: Message[]) =>
  a.map((m) => (m.running ? { ...m, running: false } : m)).filter((m) => m.text || m.files?.length)
const imageData = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
export function buildController(bridge: Bridge, desktop = true) {
  let state = emptyState(desktop)
  const listeners = new Set<() => void>()
  const subscribe = (fn: () => void) => {
    listeners.add(fn)
    return () => {
      listeners.delete(fn)
    }
  }
  function set(next: Partial<StudioState>) {
    state = { ...state, ...next, revision: state.revision + 1 }
    listeners.forEach((f) => f())
  }
  const wid = () => state.workspace?.id ?? "",
    tid = () => state.thread?.id ?? ""
  const call = <T = void>(op: string, arg: unknown = {}, w = wid(), t = tid()) => bridge<T>(op, arg, w, t)
  let toastTimer: ReturnType<typeof setTimeout>
  function notify(message: string, error = false) {
    set({ toast: { message, error } })
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => set({ toast: undefined }), error ? 7500 : 3500)
  }
  function report(e: unknown) {
    notify(e instanceof Error ? e.message : String(e), true)
  }
  const safe = async (fn: () => Promise<unknown>) => {
    try {
      await fn()
    } catch (e) {
      report(e)
    }
  }
  const schedule = (fn: () => Promise<unknown>) => {
    void safe(fn)
  }
  let writeQueue = Promise.resolve()
  function write<T>(fn: () => Promise<T>): Promise<T> {
    const task = writeQueue.then(fn)
    writeQueue = task.then(() => {}, report)
    return task
  }
  const idle = () => {
    if (!state.busy) return true
    notify("请先结束当前任务。")
    return false
  }
  let accountModels: string[] = []
  let sources: Market["sources"] = []
  const modelsFor = (s: Settings) =>
    s.provider === "chatgpt" ? accountModels : (s.profiles.find((p) => p.id === s.provider)?.models ?? [])
  const syncAccount = async () => {
    if (!state.account.loggedIn) {
      accountModels = []
      return
    }
    try {
      accountModels = await call<string[]>("accountModels")
      if (state.settings.provider === "chatgpt") {
        if (!state.settings.model && accountModels.length) patch({ model: accountModels[0] })
        else set({ allModels: accountModels })
      }
    } catch (e) {
      if (state.settings.provider === "chatgpt") report(e)
    }
  }
  let extensionVersion = 0
  async function refreshExtensions(market?: Market) {
    const version = ++extensionVersion
    const [installed, available] = await Promise.all([
      call<Extension[]>("extensions"),
      market ?? call<Market>("market"),
    ])
    if (version !== extensionVersion) return
    sources = available.sources.filter((s) => !s.builtin)
    const recommended = available.items
      .filter((v) => !v.installed && !installed.some((i) => i.name === v.name && i.installed))
      .map((i) => ({
        ...i,
        enabled: false,
        origin: i.author || available.sources.find((s) => s.id === i.sourceId)?.name || "社区",
      }))
    set({ extensions: [...installed, ...recommended], sources: sources.map((s) => s.source) })
  }
  async function refreshEnvironment() {
    set({ tools: await call<Tool[]>("tools") })
  }
  function patch(input: Partial<Settings>) {
    const s = state.settings
    if (input.mode && input.mode !== s.mode && !idle()) return
    const next = { ...s, ...input }
    if (next.provider !== s.provider) {
      next.roles = { ...defaults.roles }
      next.model =
        next.model && modelsFor(next).includes(next.model) ? next.model : (modelsFor(next)[0] ?? "")
    }
    if (input.profiles && next.provider !== "chatgpt" && !modelsFor(next).includes(next.model))
      next.model = modelsFor(next)[0] ?? ""
    // A grant belongs to this open conversation, never to an account or preset.
    const reset =
      next.provider !== s.provider ||
      input.profiles !== undefined ||
      (next.mode === "plan" && state.access === "full") ||
      (!tid() && input.defaultAccess !== undefined)
    if (reset && state.access === "full") void write(() => call("resetEngine"))
    set({
      settings: next,
      allModels: modelsFor(next),
      ...(reset ? { access: next.defaultAccess } : {}),
    })
    void write(() => call("settings", next)).then(
      () => {
        if (input.overrides) schedule(refreshEnvironment)
        if (input.disabledSkills || input.mcp) schedule(refreshExtensions)
      },
      () => {},
    )
  }
  async function persist() {
    if (!tid()) return
    const w = wid(),
      t = tid(),
      { messages, usage } = state
    await write(() => call("save", { messages, usage }, w, t))
  }
  let persistTimer: ReturnType<typeof setTimeout> | undefined
  function autosave() {
    if (persistTimer) return
    persistTimer = setTimeout(() => {
      persistTimer = undefined
      void persist().catch(() => {})
    }, 900)
  }
  async function reload() {
    const workspaces = await call<Workspace[]>("workspaces")
    const workspace = workspaces.find((w) => w.id === wid())
    set({ workspaces, workspace, thread: workspace?.threads.find((t) => t.id === tid()) })
    return workspaces
  }
  let locationVersion = 0,
    fileVersion = 0,
    dirVersion = 0
  async function select(w: string, t = "") {
    if (!idle()) return
    const version = ++locationVersion
    await writeQueue
    await call("touch", {}, w)
    const [list, memory, history, dir] = await Promise.all([
      call<Workspace[]>("workspaces"),
      call<Memory>("memory", {}, w),
      t ? call<Trace>("read", {}, w, t) : undefined,
      call<Directory>("browse", {}, w),
    ])
    if (version !== locationVersion || state.busy) return
    const workspace = list.find((x) => x.id === w)
    if (!workspace) return
    const thread = workspace.threads.find((x) => x.id === t)
    const change = w !== wid()
    if (state.access === "full") void write(() => call("resetEngine"))
    ++fileVersion
    ++dirVersion
    set({
      workspace,
      workspaces: list,
      thread,
      access: state.settings.defaultAccess,
      memory,
      messages: clearFlags(history?.messages ?? []),
      usage: history?.usage ?? undefined,
      attachments: [],
      approvals: [],
      directory: dir.path,
      entries: dir.entries,
      inspecting: false,
      ...(change ? { panel: false, selected: undefined, previewSlot: undefined, report: undefined } : {}),
    })
    if (change) schedule(refreshExtensions)
  }
  function findThread(t: string) {
    return state.workspaces.find((w) => w.threads.some((x) => x.id === t))
  }
  async function browse(path = "") {
    const version = ++dirVersion
    const dir = await call<Directory>("browse", { path })
    if (version !== dirVersion) return
    ++fileVersion
    set({
      entries: dir.entries,
      directory: dir.path,
      selected: undefined,
      report: undefined,
      previewSlot: undefined,
      inspecting: false,
      panel: true,
    })
  }
  async function openFile(entry: Entry, validate = false) {
    if (entry.dir) return browse(entry.path)
    const version = ++fileVersion
    const file = entry.path
    const pkg = /\.(bem|zip)$/i.test(file)
    set({ selected: entry, panel: true, report: undefined, inspecting: pkg, previewSlot: undefined })
    if (!pkg) return
    try {
      const report = await call<BemReport>(validate ? "validate" : "inspect", { path: file })
      if (version === fileVersion) set({ report })
    } catch (e) {
      if (version === fileVersion) report(e)
    } finally {
      if (version === fileVersion) set({ inspecting: false })
    }
  }
  function attach(paths?: string[], file?: File, source?: "clipboard" | "preview") {
    return safe(async () => {
      if (!state.workspace) throw Error("请先打开一个工作区。")
      const w = wid(),
        t = tid()
      const image = file && (await imageData(file))
      if (w !== wid() || t !== tid()) return
      const attached = await call<string[]>("attach", { paths, image, source }, w, t)
      if (w !== wid() || t !== tid()) return
      set({
        attachments: Array.from(new Set([...state.attachments, ...attached])),
      })
      if (attached.length) await relist()
    })
  }
  async function relist() {
    const w = wid(),
      d = state.directory
    if (!w) return
    const out = await call<Directory>("browse", { path: d })
    if (w !== wid() || d !== state.directory) return
    set({ entries: out.entries })
    const current = state.selected
    if (current && state.panel) {
      const updated = out.entries.find((item) => item.path === current.path)
      if (updated && (updated.modified !== current.modified || updated.size !== current.size))
        await openFile(updated)
    }
  }
  const agent = <T = void>(action: string, params: Record<string, unknown> = {}) =>
    call<T>("agent", {
      action,
      ...(["start", "fork", "compact"].includes(action)
        ? {
            mode: state.settings.mode,
            access: action === "fork" ? state.settings.defaultAccess : state.access,
          }
        : {}),
      ...params,
    })
  let turn = "",
    cancelRequested = false,
    elapsed: ReturnType<typeof setTimeout> | undefined,
    initialTokens = 0,
    activeSettings: Settings | undefined
  function append(kind: Message["kind"], text: string, files?: string[]) {
    set({ messages: [...state.messages, { id: uid(), kind, text, files }] })
  }
  function end() {
    const current = tid()
    clearTimeout(elapsed)
    clearTimeout(persistTimer)
    persistTimer = undefined
    turn = ""
    cancelRequested = false
    activeSettings = undefined
    set({ busy: false, phase: "", messages: clearFlags(state.messages), approvals: [] })
    schedule(async () => {
      await persist()
      if (tid() === current) {
        await reload()
        await relist()
        const mem = await call<Memory>("memory")
        if (tid() === current) set({ memory: mem })
      }
    })
  }
  async function stop() {
    if (!state.busy || cancelRequested) return
    cancelRequested = true
    set({ phase: "正在停止" })
    if (!turn) return
    try {
      await agent("stop", { turn })
    } catch (e) {
      if (state.busy) {
        cancelRequested = false
        report(e)
      }
    }
  }
  async function send(raw: string): Promise<boolean> {
    const text = raw.trim(),
      files = state.attachments
    if (!state.workspace || (!text && !files.length)) return false
    const s = state.settings
    if (s.provider === "chatgpt" && !state.account.loggedIn) {
      notify("请先在设置中登录 ChatGPT 或添加 API 供应商。", true)
      return false
    }
    if (s.provider !== "chatgpt" && !s.model) {
      notify("请先选择模型。", true)
      return false
    }
    const steer = state.busy
    if (steer && !turn) {
      notify("正在连接，稍后再追加指令。")
      return false
    }
    if (!steer) {
      set({ busy: true, phase: "正在准备工作区" })
    }
    try {
      await writeQueue
      if (!state.thread) {
        const title = text.split("\n")[0].slice(0, 32) || files[0]?.split(/[\\/]/).pop() || "新对话"
        const id = await call<string>("create", { title })
        const updated = await reload()
        const thread = updated.find((w) => w.id === wid())?.threads.find((t) => t.id === id)
        if (!thread) throw Error("无法创建对话")
        set({ thread })
      }
      append("user", text, files)
      set({ attachments: [], phase: steer ? "正在追加指令" : "正在连接 Codex" })
      await persist()
      if (steer) {
        await agent("steer", { turn, text, files })
        return true
      }
      activeSettings = s
      initialTokens = state.usage?.total ?? 0
      if (s.persistent && s.mode !== "plan" && s.budgetMinutes > 0)
        elapsed = setTimeout(() => {
          append("notice", "时间预算已到，正在请求停止。")
          void stop()
        }, s.budgetMinutes * 60000)
      const response = await agent<{ turn: string }>("start", { text, files })
      if (state.busy && !turn) {
        turn = response.turn
        if (cancelRequested) {
          cancelRequested = false
          await stop()
        }
      }
      return true
    } catch (e) {
      set({ attachments: Array.from(new Set([...files, ...state.attachments])) })
      append("error", String(e))
      if (!steer) end()
      return false
    }
  }
  function receive(packet: { thread: string; event: Event }) {
    if (tid() !== packet.thread || !state.busy) return
    const { event } = packet,
      { method, params: p } = event
    if (event.id != null) {
      set({ approvals: [...state.approvals, approval(event)], phase: "等待确认" })
      return
    }
    switch (method) {
      case "studio/mcpStartup":
        if (p.unavailable?.length) {
          append(
            "notice",
            `本轮开始时仍未就绪的 MCP 有 ${p.unavailable.join("、")}。本轮可继续，稍后可重试或检查扩展配置。`,
          )
        } else if (!cancelRequested) set({ phase: "正在连接 MCP 工具" })
        return
      case "studio/permissionNotice":
        append("notice", p.message)
        return
      case "guardianWarning":
        if (p.message) notify(p.message, true)
        return
      case "turn/started":
        turn = p.turn.id
        set({ phase: "正在处理" })
        if (cancelRequested) {
          cancelRequested = false
          void stop()
        }
        return
      case "serverRequest/resolved":
        set({
          approvals: state.approvals.filter((a) => a.id !== JSON.stringify(p.requestId)),
          phase: "正在处理",
        })
        return
      case "thread/tokenUsage/updated": {
        if (!p.tokenUsage) return
        const s = activeSettings ?? state.settings
        const u = usageFrom(
          p.tokenUsage,
          s.profiles.find((x) => x.id === s.provider),
        )
        set({ usage: u })
        if (
          s.persistent &&
          s.mode !== "plan" &&
          s.budgetTokens > 0 &&
          !cancelRequested &&
          u.total - initialTokens >= s.budgetTokens
        ) {
          append("notice", "已达到用量预算，正在请求停止。")
          void stop()
        }
        return
      }
      case "studio/exit":
        append("error", p.message || "Codex 连接已断开，请重试。")
        end()
        return
      case "error":
        if (p.willRetry) {
          set({ phase: "连接中断，正在重试" })
          return
        }
        append("error", p.error?.message || "执行失败")
        return
      case "turn/completed": {
        if (turn && p.turn?.id && p.turn.id !== turn) return
        const status = p.turn?.status
        if (status === "failed" && state.messages.at(-1)?.kind !== "error")
          append("error", p.turn?.error?.message || "执行失败")
        if (status === "interrupted") append("notice", "已停止当前任务，保留已经完成的工作。")
        end()
        return
      }
      case "thread/compacted":
        notify("上下文已压缩")
        return
    }
    const row = eventRow(event)
    if (row) {
      const [m, delta] = row
      if (m.kind === "summary" && state.settings.summary === "none") return
      const phase = m.running && m.title ? m.title : m.kind === "assistant" ? "正在回复" : "正在处理"
      set({ messages: merge(state.messages, m, delta), phase })
      autosave()
    }
  }
  async function init() {
    if (!desktop) {
      set({ ready: true })
      return
    }
    try {
      const data = await call<{ settings: Partial<Settings>; workspaces: Workspace[]; account: Account }>(
        "init",
      )
      const settings = { ...structuredClone(defaults), ...data.settings }
      settings.defaultAccess = settings.defaultAccess === "auto" ? "auto" : "ask"
      settings.prompts = { ...defaults.prompts, ...settings.prompts }
      settings.roles = { ...defaults.roles, ...settings.roles }
      if (settings.provider !== "chatgpt" && !settings.profiles.some((p) => p.id === settings.provider)) {
        settings.provider = "chatgpt"
        settings.model = ""
      }
      set({
        settings,
        access: settings.defaultAccess,
        account: data.account,
        workspaces: data.workspaces,
        allModels: modelsFor(settings),
      })
      if (!data.settings.prompts) await call("settings", settings)
      await Promise.all([
        safe(refreshEnvironment),
        safe(refreshExtensions),
        safe(async () => {
          set({ memory: await call<Memory>("memory") })
        }),
      ])
      if (data.account.loggedIn && settings.provider === "chatgpt") schedule(syncAccount)
    } catch (e) {
      report(e)
    } finally {
      set({ ready: true })
    }
  }
  const provider = <T>(action: string, profile: Provider, key?: string, headers?: string) =>
    call<T>("provider", { action, profile, secret: { key, headers } })
  const actions: StudioActions = {
    notify,
    patch,
    setAccess: (access) => {
      if (state.settings.mode === "plan" || state.access === access || !idle()) return
      if (state.access === "full") void write(() => call("resetEngine"))
      set({ access })
    },
    send,
    attach,
    openWorkspace: (create = false) =>
      safe(async () => {
        if (!idle()) return
        if (android) {
          set({ workspacePicker: create ? "create" : "open" })
          return
        }
        const v = await call<{ id: string } | null>("open", { create })
        if (v) await select(v.id)
      }),
    closeWorkspacePicker: () => set({ workspacePicker: undefined }),
    selectWorkspace: (id) => schedule(() => select(id)),
    forgetWorkspace: (id) =>
      safe(async () => {
        if (!idle()) return
        await call("forget", {}, id)
        if (wid() === id) {
          ++locationVersion
          ++fileVersion
          ++dirVersion
          set({
            workspace: undefined,
            access: state.settings.defaultAccess,
            thread: undefined,
            messages: [],
            approvals: [],
            directory: "",
            entries: [],
            attachments: [],
            selected: undefined,
            report: undefined,
            panel: false,
            memory: { project: "", notes: "", summary: state.memory.summary },
          })
          await call("resetEngine")
        }
        await reload()
        await refreshExtensions()
      }),
    newThread: () =>
      schedule(async () => {
        if (wid()) await select(wid())
        else await actions.openWorkspace()
      }),
    selectThread: (t) =>
      schedule(async () => {
        const w = findThread(t)
        if (w && t !== tid()) await select(w.id, t)
      }),
    renameThread: (t, title) =>
      safe(async () => {
        await call("rename", { title }, findThread(t)?.id, t)
        await reload()
      }),
    archiveThread: (t) =>
      safe(async () => {
        if (!idle()) return
        const w = findThread(t)
        const current = t === tid()
        await call("archive", {}, w?.id, t)
        if (current) await select(wid())
        else await reload()
        notify("对话已归档。")
      }),
    archived: (w) => call<Thread[]>("archived", {}, w),
    restore: (w, t) =>
      safe(async () => {
        if (!idle()) return
        await call("restore", {}, w, t)
        await select(w, t)
      }),
    forkThread: () =>
      safe(async () => {
        if (!tid() || !idle()) return
        const w = wid()
        set({ busy: true, phase: "正在创建分支" })
        let t = ""
        try {
          t = await agent<string>("fork", { title: state.thread?.title + " · 分支" })
        } finally {
          set({ busy: false, phase: "" })
        }
        if (t) await select(w, t)
      }),
    stop: () => schedule(stop),
    compact: () =>
      schedule(async () => {
        if (!tid() || !idle()) return
        set({ busy: true, phase: "正在压缩上下文" })
        try {
          await agent("compact")
        } catch (e) {
          end()
          throw e
        }
      }),
    answer: (id, answer) =>
      schedule(async () => {
        await agent("answer", { id, answer })
        set({ approvals: state.approvals.filter((x) => x.id !== id), phase: "正在处理" })
      }),
    detach: (path) => set({ attachments: state.attachments.filter((v) => v !== path) }),
    paste: (image, source = "clipboard") => attach(undefined, image, source),
    panel: (panel) => {
      set({ panel })
      if (panel && wid()) schedule(relist)
    },
    browse: (path) => safe(() => browse(path)),
    selectFile: (entry) => schedule(() => openFile(entry)),
    showFile: (path) =>
      schedule(async () => {
        const raw = path.replace(/^file:\/\//, "").replace(/^\/([A-Z]:)/i, "$1")
        const file = await call<Entry>("stat", { path: raw })
        if (!file.dir) {
          const parent = file.path.substring(
            0,
            Math.max(file.path.lastIndexOf("\\"), file.path.lastIndexOf("/")),
          )
          if (parent !== state.directory) await browse(parent)
        }
        await openFile(file)
      }),
    validate: () =>
      safe(async () => {
        if (state.selected) await openFile(state.selected, true)
      }),
    mark: (path) =>
      schedule(async () => {
        const marked = await call<boolean>("mark", { path })
        if (state.selected?.path === path) set({ selected: { ...state.selected, marked } })
        await relist()
      }),
    reveal: (path) =>
      schedule(() => call("reveal", { path }, state.workspaces.find((w) => w.path === path)?.id ?? wid())),
    external: (url) => schedule(() => call("external", { url })),
    async saveProvider(profile, key, headers) {
      if (!idle()) return false
      const profiles = await provider<Provider[]>("save", profile, key, headers)
      patch({ profiles, provider: profile.id, model: profile.models[0] })
      await writeQueue
      notify("已保存供应商配置。")
      return true
    },
    removeProvider: (id) =>
      safe(async () => {
        if (!idle()) return
        const profiles = await call<Provider[]>("provider", { action: "delete", profile: { id } })
        patch({ profiles, ...(id === state.settings.provider ? { provider: "chatgpt", model: "" } : {}) })
        notify("配置已删除。")
      }),
    testProvider: (p, k, h, probe = "test") => provider<string>(probe, p, k, h),
    listModels: (p, k, h) => provider<string[]>("models", p, k, h),
    login: (other = false) =>
      safe(async () => {
        if (!idle() || state.account.pending) return
        set({ account: { ...state.account, pending: true } })
        try {
          const account = await call<Account>("login", { other })
          set({ account })
          patch({ provider: "chatgpt", model: "" })
          await syncAccount()
          notify("ChatGPT 授权成功。")
        } finally {
          set({ account: { ...state.account, pending: false } })
        }
      }),
    cancelLogin: () => safe(() => call("cancelLogin")),
    logout: () =>
      safe(async () => {
        if (!idle()) return
        const v = await call<{ revoked: boolean }>("logout")
        accountModels = []
        set({ account: await call<Account>("account"), allModels: modelsFor(state.settings) })
        if (state.settings.provider === "chatgpt") patch({ model: "" })
        notify(
          v.revoked ? "已退出登录。" : "已清除本机凭据，远端撤销未确认。可在 ChatGPT 设置中断开连接。",
          !v.revoked,
        )
      }),
    refresh: () =>
      safe(async () => {
        await writeQueue
        await Promise.all([refreshEnvironment(), refreshExtensions()])
        notify("已重新检测本机环境。")
      }),
    selectTool: (id) =>
      safe(async () => {
        const path = await call<string | null>("selectTool", { id })
        if (path) patch({ overrides: { ...state.settings.overrides, [id]: path } })
      }),
    openTool: (id, path) =>
      safe(async () => {
        if (id === "blender-session") notify("正在启动独立的 Blender MCP 会话…")
        const result = await call<string | null>("openTool", { id, path })
        if (result) notify(result)
      }),
    saveMemory: (project, notes) =>
      safe(async () => {
        const w = wid()
        const original = state.memory
        const changed = {
          ...(project !== original.project || notes === original.notes ? { project } : {}),
          ...(notes !== original.notes ? { notes } : {}),
        }
        let memory: Memory
        try {
          memory = await call<Memory>("memorySave", {
            ...changed,
            original: { project: original.project, notes: original.notes },
          })
        } catch (e) {
          const current = await call<Memory>("memory")
          if (w === wid()) set({ memory: current })
          throw e
        }
        if (w === wid()) {
          set({ memory })
          notify("已保存至当前工程。")
        }
      }),
    revealMemory: () => schedule(() => call("memoryReveal")),
    toggleExtension: (id, enabled) => {
      if (!idle()) return
      if (["blender-community", "blender-official"].includes(id)) {
        patch({ mcp: enabled ? (id === "blender-community" ? "community" : "official") : "off" })
      } else {
        const disabled = new Set(state.settings.disabledSkills)
        if (enabled) disabled.delete(id)
        else disabled.add(id)
        patch({ disabledSkills: [...disabled] })
      }
      schedule(() => call("resetEngine"))
    },
    importExtension: async (kind, scope, config) => {
      if (!idle()) return false
      const ok = await call<boolean>("extImport", { kind, scope, config })
      if (ok) {
        await refreshExtensions()
        notify("扩展已添加。")
      }
      return ok
    },
    removeExtension: (id) =>
      schedule(async () => {
        if (!idle()) return
        await call("extRemove", { id })
        await refreshExtensions()
        await call("resetEngine")
        notify("扩展已移除。")
      }),
    exportPrompts: () =>
      safe(async () => {
        if (await call<boolean>("exportPrompts", state.settings.prompts)) notify("已导出提示词。")
      }),
    importPrompts: () =>
      safe(async () => {
        const prompts = await call<Prompts | null>("importPrompts")
        if (prompts) {
          patch({ prompts })
          notify("已导入提示词。")
        }
      }),
    async installExtension(id) {
      if (!idle()) return false
      try {
        const market = await call<Market>("marketInstall", { id, scope: "global" })
        await refreshExtensions(market)
        notify("扩展已安装。")
        return true
      } catch (e) {
        report(e)
        return false
      }
    },
    market: (op, source) =>
      safe(async () => {
        const key = sources.find((s) => s.source === source)?.id
        if (op === "remove" && !key) throw Error("找不到该来源")
        const data = await call<Market | null>(
          { refresh: "marketRefresh", add: "marketAdd", remove: "marketRemove", local: "marketLocal" }[op],
          { id: key ?? "", source },
        )
        if (data) {
          await refreshExtensions(data)
          const error = data.sources.find((s) => s.error)?.error
          notify(error ? "来源不可用，已保留缓存。" + error : "商店目录已更新。", !!error)
        }
      }),
    about: (op) => call<string>("about", { op }),
  }
  return {
    init,
    actions,
    subscribe,
    receive,
    snapshot: () => state,
    flush: async () => {
      await writeQueue
      if (state.busy) await persist()
    },
  }
}
