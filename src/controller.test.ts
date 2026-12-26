import { it, expect, vi, afterEach } from "vitest"
import { buildController, type Bridge } from "./controller"
import { defaults } from "./defaults"
import * as mobile from "./mobile"

function harness() {
  const api = {
    id: "local",
    name: "test",
    url: "http://localhost/v1",
    models: ["small"],
    hasKey: false,
    hasHeaders: false,
  }
  const config = {
    ...defaults,
    profiles: [api],
    model: "small",
    provider: "local",
    persistent: true,
    budgetTokens: 80,
  }
  const threads = [{ id: "thread", title: "预览", updated: 0 }]
  const workspaces = [{ id: "dir", path: "C:\\project", name: "project", recent: 1, threads }]
  const requests: string[] = []
  const turns: unknown[] = []
  const call: Bridge = async <T>(op: string, data: unknown) => {
    const arg = data as Record<string, unknown>
    requests.push(op + ":" + String(arg.action || ""))
    if (op === "agent" && arg.action === "start") turns.push(arg.access)
    if (op === "settings") {
      expect(arg).not.toHaveProperty("access")
      expect(arg.defaultAccess).not.toBe("full")
    }
    const values: Record<string, unknown> = {
      init: { workspaces, settings: config, account: { loggedIn: false, label: "" } },
      market: { sources: [], items: [] },
      workspaces,
      memory: { project: "", notes: "", summary: "" },
      extensions: [],
      tools: [],
      open: { id: "dir" },
      browse: { path: workspaces[0].path, entries: [] },
      create: "thread",
      agent: { turn: "turn" },
      read: { messages: [] },
    }
    return values[op] as T
  }
  const c = buildController(call)
  const event = (method: string, params: Record<string, unknown>, id?: number, thread = "thread") =>
    c.receive({ thread, event: { method, params, id } })
  return { c, event, requests, turns }
}
afterEach(() => {
  vi.useRealTimers()
})
it("Android 打开和新建共用可取消的目录选择器，不调用桌面文件对话框", async () => {
  const platform = vi.spyOn(mobile, "android", "get").mockReturnValue(true)
  try {
    const { c, requests } = harness()
    await c.init()
    for (const create of [false, true]) {
      await c.actions.openWorkspace(create)
      expect(c.snapshot().workspacePicker).toBe(create ? "create" : "open")
      c.actions.closeWorkspacePicker()
      expect(c.snapshot().workspacePicker).toBeUndefined()
    }
    expect(requests).not.toContain("open:")
    expect(c.snapshot().workspace).toBeUndefined()
  } finally {
    platform.mockRestore()
  }
})
it("串联选择工作区、追加任务、审批、预算和停止，丢弃其他对话的事件", async () => {
  const { c, event, requests } = harness()
  await c.init()
  expect(await c.actions.send("禁止临时对话")).toBe(false)
  await c.actions.openWorkspace()
  expect(await c.actions.send("预览")).toBe(true)
  event("turn/started", { turn: { id: "turn" } })
  event("item/agentMessage/delta", { itemId: "a", delta: "串台" }, undefined, "other")
  event("item/agentMessage/delta", { itemId: "a", delta: "预览" })
  event("item/agentMessage/delta", { itemId: "a", delta: "中" })
  expect(c.snapshot().messages.at(-1)?.text).toBe("预览中")
  expect(await c.actions.send("只看眼镜")).toBe(true)
  expect(requests).toContain("agent:steer")
  event("item/fileChange/requestApproval", { reason: "只改一处" }, 7)
  expect(c.snapshot().approvals[0].id).toBe("7")
  c.actions.answer("7", false)
  await Promise.resolve()
  expect(requests).toContain("agent:answer")
  event("thread/tokenUsage/updated", {
    tokenUsage: { last: { totalTokens: 25 }, total: { totalTokens: 89 } },
  })
  expect(requests).toContain("agent:stop")
  event("turn/completed", { turn: { id: "turn", status: "interrupted" } })
  expect(c.snapshot().busy).toBe(false)
  expect(c.snapshot().messages.every((x) => !x.running)).toBe(true)
  await c.flush()
  expect(requests.filter((x) => x === "save:").length).toBeGreaterThan(1)
})
it("切换到另一个供应商时清除跨供应商的模型选择", async () => {
  const { c } = harness()
  await c.init()
  c.actions.patch({ roles: { ...defaults.roles, vision: "a", agent: "b" } })
  c.actions.patch({ provider: "chatgpt" })
  expect(c.snapshot().settings.roles).toEqual(defaults.roles)
  expect(c.snapshot().settings.model).toBe("")
  expect(defaults.persistent).toBe(false)
})

it("审批权限以对话为界，记录自动审查结果，规划和换会话时收回完全访问", async () => {
  const { c, event, turns, requests } = harness()
  await c.init()
  await c.actions.openWorkspace()
  expect(c.snapshot().access).toBe("ask")
  c.actions.patch({ defaultAccess: "auto" })
  await c.actions.send("查看场景")
  c.actions.setAccess("full")
  expect(c.snapshot().access).toBe("auto")
  event("item/autoApprovalReview/started", { reviewId: "r" })
  event("item/autoApprovalReview/completed", {
    reviewId: "r",
    review: { status: "denied", rationale: "未授权上传" },
  })
  const rows = c.snapshot().messages.filter((m) => m.id === "approval-r")
  expect(rows).toMatchObject([{ kind: "notice", text: "未授权上传", running: false }])
  expect(requests).not.toContain("agent:answer")
  event("turn/completed", { turn: { id: "turn", status: "completed" } })
  c.actions.setAccess("full")
  await c.actions.send("本轮执行")
  expect(turns).toEqual(["auto", "full"])
  event("turn/completed", { turn: { id: "turn", status: "completed" } })
  c.actions.patch({ mode: "plan" })
  c.actions.setAccess("full")
  expect(c.snapshot().access).toBe("auto")
  c.actions.patch({ mode: "auto" })
  c.actions.setAccess("full")
  await c.actions.openWorkspace()
  expect(c.snapshot().access).toBe("auto")
  expect(requests).toContain("resetEngine:")
  await c.flush()
})
