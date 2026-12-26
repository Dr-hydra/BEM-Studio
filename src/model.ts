import type { ReactNode } from "react"
export type Mode = "auto" | "collaborate" | "plan"
export type Access = "ask" | "auto" | "full"
export type Detail = "compact" | "standard" | "verbose"
export type Effort = "default" | "low" | "medium" | "high" | "xhigh"
export type Provider = {
  id: string
  name: string
  url: string
  models: string[]
  hasKey: boolean
  hasHeaders: boolean
  context?: number
  compact?: number
  priceIn?: number
  priceOut?: number
  vision?: boolean
}
export type Prompts = { core: string; global: string; auto: string; collaborate: string; plan: string }
export type Settings = {
  mode: Mode
  defaultAccess: Exclude<Access, "full">
  detail: Detail
  effort: Effort
  summary: "auto" | "concise" | "detailed" | "none"
  provider: string
  model: string // "chatgpt" = 登录通道，model 空则自动
  profiles: Provider[]
  prompts: Prompts
  memoryRead: boolean
  memoryWrite: boolean
  memoryCorrections: string
  overrides: Record<string, string> // key = 环境工具 id
  roles: { agent: string; vision: string; extract: string; consolidate: string }
  mcp: "community" | "official" | "off"
  disabledSkills: string[]
  previewPlatform: "windows" | "android"
  persistent: boolean
  budgetMinutes: number
  budgetTokens: number
}
export type Workspace = { id: string; name: string; path: string; recent: number; threads: Thread[] }
export type Thread = { id: string; title: string; updated: number }
export type Entry = {
  path: string
  name: string
  dir: boolean
  size: number
  modified: number
  marked: boolean
}
export type BemReport = {
  name: string
  author: string
  id: string
  version: string
  format: string
  target: string
  size: number
  meshes: number
  textures: number
  options: number
  parameters: number
  vertices: number
  toolVersion: string
  command: "inspect" | "validate"
  success: boolean
  issues: string[]
  renderVerified: false
}
export type Message = {
  id: string
  kind: "user" | "assistant" | "progress" | "summary" | "tool" | "error" | "notice" | "plan"
  text: string
  title?: string
  running?: boolean
  files?: string[]
}
export type Question = {
  id: string
  header: string
  question: string
  options?: { label: string; description?: string }[]
}
export type Approval = { id: string; title: string; detail: string; questions?: Question[] }
export type Tool = {
  warning?: string
  id: string
  name: string
  path: string
  status: string
  ready: boolean
  selectable: boolean
  url?: string
  choices?: string[]
}
export type Extension = {
  id: string
  name: string
  kind: "skill" | "mcp" | "plugin"
  description: string
  origin: string
  installed: boolean
  enabled: boolean
  url?: string
  path?: string
  custom?: boolean
  scope?: "workspace" | "global"
  installable?: boolean
  version?: string
  license?: string
  dependencies?: string[]
}
export type Account = {
  loggedIn: boolean
  label: string
  plan?: string
  pending?: boolean
  registered?: boolean
}
export type Usage = {
  used: number
  limit: number
  input: number
  output: number
  total: number
  cost?: number
}
export type Memory = { project: string; notes: string; summary: string; trusted?: boolean } // 项目提示、项目记忆、全局经验摘要
export type StudioState = {
  desktop: boolean
  access: Access
  ready: boolean
  workspaces: Workspace[]
  workspacePicker?: "create" | "open"
  workspace?: Workspace
  thread?: Thread
  sources: string[]
  messages: Message[]
  approvals: Approval[]
  busy: boolean
  phase: string
  usage?: Usage
  settings: Settings
  defaults: Settings
  account: Account
  tools: Tool[]
  extensions: Extension[]
  directory: string
  entries: Entry[]
  selected?: Entry
  report?: BemReport
  previewSlot?: ReactNode
  inspecting: boolean
  memory: Memory
  attachments: string[]
  allModels: string[]
  panel: boolean
  toast?: { message: string; error: boolean }
  revision: number
}
export type StudioActions = {
  setAccess: (access: Access) => void
  installExtension: (id: string) => Promise<boolean>
  market: (op: "refresh" | "add" | "remove" | "local", source?: string) => Promise<void>
  about: (op: "license" | "update") => Promise<string>
  openWorkspace: (create?: boolean) => Promise<void>
  closeWorkspacePicker: () => void
  selectWorkspace: (id: string) => void
  forgetWorkspace: (id: string) => Promise<void>
  newThread: () => void
  selectThread: (id: string) => void
  renameThread: (id: string, title: string) => Promise<void>
  archiveThread: (id: string) => Promise<void>
  forkThread: () => Promise<void>
  archived: (wid: string) => Promise<Thread[]>
  restore: (wid: string, tid: string) => Promise<void>
  send: (text: string) => Promise<boolean>
  stop: () => void
  compact: () => void
  answer: (id: string, answer: boolean | Record<string, string>) => void
  attach: (paths?: string[]) => Promise<void>
  detach: (path: string) => void
  paste: (image: File, source?: "clipboard" | "preview") => Promise<void>
  panel: (show: boolean) => void
  browse: (absolutePath?: string) => Promise<void> // undefined for workspace root
  selectFile: (entry: Entry) => void
  showFile: (path: string) => void
  validate: () => Promise<void>
  mark: (path: string) => void
  reveal: (path: string) => void
  external: (url: string) => void
  notify: (message: string, error?: boolean) => void
  patch: (settings: Partial<Settings>) => void // auto-save
  saveProvider: (profile: Provider, key?: string, headers?: string) => Promise<boolean>
  removeProvider: (id: string) => Promise<void>
  testProvider: (
    profile: Provider,
    key?: string,
    headers?: string,
    probe?: "test" | "testTool" | "testVision",
  ) => Promise<string>
  listModels: (profile: Provider, key?: string, headers?: string) => Promise<string[]>
  login: (other?: boolean) => Promise<void>
  cancelLogin: () => Promise<void>
  logout: () => Promise<void>
  refresh: () => Promise<void>
  selectTool: (id: string) => Promise<void>
  openTool: (id: string, path?: string) => Promise<void>
  saveMemory: (project: string, notes: string) => Promise<void>
  revealMemory: () => void
  toggleExtension: (id: string, enabled: boolean) => void
  importExtension: (kind: "skill" | "mcp", scope: "global" | "workspace", json?: string) => Promise<boolean>
  removeExtension: (id: string) => void
  exportPrompts: () => Promise<void>
  importPrompts: () => Promise<void>
}
export type StudioProps = { state: StudioState; actions: StudioActions }
