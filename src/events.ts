import type { Approval, Message, Usage, Provider } from "./model"

// The protocol adds new item types over time. Only surface the known UI fields.
export type Event = { method: string; params: Record<string, any>; id?: number | string }
export function usageFrom(v: any, p?: Provider): Usage {
  const t = v.total || {},
    l = v.last || {}
  const input = t.inputTokens ?? 0,
    output = t.outputTokens ?? 0
  return {
    input,
    output,
    used: l.totalTokens ?? 0,
    limit: v.modelContextWindow ?? p?.context ?? 0,
    total: t.totalTokens ?? input + output,
    cost:
      p && (p.priceIn != null || p.priceOut != null)
        ? (input * (p.priceIn ?? 0) + output * (p.priceOut ?? 0)) / 1e6
        : undefined,
  }
}
export function merge(messages: Message[], patch: Message, append = false): Message[] {
  const index = messages.findIndex((m) => m.id === patch.id)
  if (index === -1) return [...messages, patch]
  const previous = messages[index]
  let content = append ? previous.text + patch.text : patch.text || previous.text
  if (patch.kind === "tool" && content.length > 80000)
    content = "…（较早的输出已折叠）\n" + content.slice(-76000)
  const changed = { ...previous, ...patch, text: content }
  const list = messages.slice()
  list[index] = changed
  return list
}
const asText = (value: any) =>
  value == null ? "" : typeof value === "string" ? value : JSON.stringify(value, null, 2)
function trimLog(value: any) {
  const str = asText(value)
  return str.length > 48000 ? str.slice(0, 22000) + "\n…\n" + str.slice(-24000) : str
}
export function eventRow({ method, params: p }: Event): [Message, boolean?] | undefined {
  const it = p.item || {}
  const id = it.id || p.itemId
  const running = method !== "item/completed"
  const delta = p.delta || ""
  switch (method) {
    case "item/autoApprovalReview/started":
    case "item/autoApprovalReview/completed": {
      if (!p.reviewId) return
      const id = `approval-${p.reviewId}`
      if (method.endsWith("/started")) return [{ id, kind: "progress", text: "正在自动审批", running: true }]
      const review = p.review ?? {}
      if (review.status === "approved")
        return [{ id, kind: "progress", text: "自动审批已通过", running: false }]
      const title =
        review.status === "timedOut"
          ? "自动审批超时"
          : review.status === "aborted"
            ? "自动审批已中断"
            : "自动审批未通过"
      return [
        {
          id,
          kind: "notice",
          title,
          text: review.rationale || "该操作未获批准，可查看工具详情或改用按需审批。",
          running: false,
        },
      ]
    }
    case "item/agentMessage/delta":
      return [{ id, kind: "assistant", text: delta, running: true }, true]
    case "item/reasoning/summaryTextDelta":
      return [{ id, kind: "summary", text: delta, running: true }, true]
    case "item/commandExecution/outputDelta":
      return [{ id, kind: "tool", text: delta, running: true }, true]
    case "item/mcpToolCall/progress":
      return [{ id, kind: "tool", text: "\n" + p.message, running: true }, true]
    case "item/plan/delta":
      return [{ id, kind: "plan", text: delta, running: true }, true]
    case "turn/plan/updated":
      return [
        {
          id: "plan-" + p.turnId,
          kind: "plan",
          text: [
            p.explanation,
            ...(p.plan ?? []).map(
              (i: any) =>
                (i.status === "completed" ? "✓ " : i.status === "inProgress" ? "→ " : "· ") + i.step,
            ),
          ]
            .filter(Boolean)
            .join("\n\n"),
        },
      ]
    case "item/started":
    case "item/completed":
      break
    default:
      return
  }
  if (!id) return
  const common = { id, running }
  switch (it.type) {
    case "agentMessage":
      return [{ ...common, kind: "assistant", text: it.text ?? "" }]
    case "reasoning": {
      const content = (it.summary ?? []).map((x: any) => x?.text ?? String(x)).join("\n")
      if (content) return [{ ...common, kind: "summary", text: content }]
      return
    }
    case "plan":
      return [{ ...common, kind: "plan", text: it.text ?? "" }]
    case "commandExecution":
      return [
        {
          ...common,
          kind: "tool",
          title: running
            ? "正在执行命令"
            : it.exitCode === 0
              ? "命令已完成"
              : "命令结束 · " + (it.exitCode ?? it.status),
          text: [it.command, trimLog(it.aggregatedOutput)].filter(Boolean).join("\n"),
        },
      ]
    case "fileChange":
      return [
        {
          ...common,
          kind: "tool",
          title: running ? "正在修改文件" : it.status === "completed" ? "文件修改完成" : "文件变更记录",
          files: (it.changes ?? []).map((f: any) => f.path).filter(Boolean),
          text: trimLog((it.changes ?? []).map((f: any) => f.diff).join("\n")),
        },
      ]
    case "mcpToolCall":
      return [
        {
          ...common,
          kind: "tool",
          title: [it.server, it.tool, it.error ? "失败" : ""].filter(Boolean).join(" · "),
          text: trimLog({ arguments: it.arguments, result: it.result, error: it.error }),
        },
      ]
    case "collabAgentToolCall":
      return [
        {
          ...common,
          kind: "tool",
          title: "子代理 · " + it.tool,
          text: trimLog(it.agentsStates ?? it.prompt),
        },
      ]
    case "webSearch":
      return [{ ...common, kind: "tool", title: "检索资料", text: it.query ?? "" }]
    case "contextCompaction":
      return [{ ...common, kind: "progress", text: running ? "正在压缩上下文" : "上下文已压缩" }]
  }
}
export function approval({ id, method, params: p }: Event): Approval {
  const base = { id: JSON.stringify(id) }
  if (method === "item/tool/requestUserInput")
    return { ...base, title: "需要你的选择", questions: p.questions, detail: "" }
  if (method === "item/permissions/requestApproval")
    return {
      ...base,
      title: "申请本轮额外权限",
      detail: [p.reason, asText(p.permissions)].filter(Boolean).join("\n"),
    }
  if (method === "mcpServer/elicitation/request") {
    const match = /^Allow the ([\w.-]+) MCP server to run tool "([\w.-]+)"\?$/.exec(p.message ?? "")
    const schema = p.requestedSchema
    if (
      match &&
      match[1] === p.serverName &&
      schema?.type === "object" &&
      !Object.keys(schema.properties ?? {}).length &&
      !schema.required?.length
    ) {
      return {
        ...base,
        title: "允许本次工具调用？",
        detail: `${match[1]} · ${match[2]}\n可展开上方工具记录查看调用参数。`,
      }
    }
  }
  const detail = [
    p.reason,
    p.command ?? p.message,
    p.cwd,
    p.grantRoot,
    p.networkApprovalContext,
    p.requestedSchema,
  ]
    .filter(Boolean)
    .map(asText)
    .join("\n")
  const title =
    method.includes("fileChange") || method === "applyPatchApproval"
      ? "允许修改文件？"
      : method.includes("elicitation")
        ? "工具请求确认"
        : "允许本次操作？"
  return { ...base, title, detail: detail || method }
}
