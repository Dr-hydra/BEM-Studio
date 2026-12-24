import { useState } from "react"
import {
  ArrowRight,
  Check,
  CircleUserRound,
  Cloud,
  Eye,
  EyeOff,
  KeyRound,
  PencilLine,
  Plus,
  Trash2,
} from "lucide-react"
import type { Provider } from "../model"
import { Busy, Confirm, IconButton, Modal, Switch, type ViewProps } from "./common"

function ProviderEditor({ start, props, close }: { start: Provider; props: ViewProps; close: () => void }) {
  const { state, actions } = props
  const [profile, setProfile] = useState(start)
  const [models, setModels] = useState(start.models.join("\n"))
  const [key, setKey] = useState("")
  const [headers, setHeaders] = useState("")
  const [show, setShow] = useState(false)
  const [pending, setPending] = useState("")
  const [result, setResult] = useState("")
  const [available, setAvailable] = useState<string[]>([])
  const updated = {
    ...profile,
    name: profile.name.trim(),
    url: profile.url.trim(),
    models: Array.from(new Set(models.split(/[\s,，]+/).filter(Boolean))),
  }
  const original = state.settings.profiles.find((p) => p.id === start.id)
  const targetChange = state.settings.provider !== profile.id || original?.url !== updated.url
  const secret = [key.trim() || undefined, headers.trim() || undefined] as const
  function change(update: Partial<Provider>) {
    setResult("")
    setProfile((p) => ({ ...p, ...update }))
  }
  async function run(action: "test" | "testTool" | "testVision" | "list" | "save") {
    setResult("")
    if (!updated.url) {
      setResult("请填写服务地址。")
      return
    }
    if (action === "save" && (!updated.name || !updated.models.length)) {
      setResult("请填写供应商名称，并至少选择或填写一个模型。")
      return
    }
    setPending(action)
    try {
      if (action === "save") {
        const ok = await actions.saveProvider(updated, ...secret)
        if (ok) close()
        else setResult("保存失败，请检查服务地址和凭据格式。")
      }
      if (action === "test" || action === "testTool" || action === "testVision")
        setResult(await actions.testProvider(updated, ...secret, action))
      if (action === "list") {
        const names = Array.from(new Set(await actions.listModels(updated, ...secret)))
        setAvailable(names)
        setResult(
          names.length
            ? `找到 ${names.length} 个模型，点击下方名称添加或移除。`
            : "没有获取到模型，可手动填写模型名称。",
        )
      }
    } catch (e) {
      setResult(String(e))
    } finally {
      setPending("")
    }
  }
  return (
    <Modal
      large
      title={original ? "编辑供应商" : "添加供应商"}
      subheading="Responses API"
      close={() => {
        if (!pending) close()
      }}
    >
      <form
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault()
          if (!pending) void run("save")
        }}
      >
        <div className="bs-modal-body bs-provider-body">
          <div className="bs-provider-grid">
            <label>
              供应商名称
              <input
                autoFocus
                placeholder="自定义名称"
                required
                value={profile.name}
                onChange={(e) => change({ name: e.target.value })}
              />
            </label>
            <label>
              服务地址 / Base URL
              <input
                type="url"
                required
                placeholder="https://api.openai.com/v1"
                value={profile.url}
                onChange={(e) => {
                  change({ url: e.target.value })
                  setAvailable([])
                }}
              />
            </label>
          </div>
          <label>
            API Key
            <span className="bs-password">
              <input
                type={show ? "text" : "password"}
                aria-label="API Key"
                spellCheck={false}
                autoComplete="new-password"
                placeholder={profile.hasKey ? "已保存，留空使用原密钥" : "无需鉴权的本地服务可留空"}
                value={key}
                onChange={(e) => {
                  setKey(e.target.value)
                  setResult("")
                }}
              />
              <IconButton
                label={show ? "隐藏密钥" : "显示密钥"}
                icon={show ? EyeOff : Eye}
                onClick={() => setShow(!show)}
              />
            </span>
          </label>
          <div>
            <div className="bs-section-top">
              <label htmlFor="bs-provider-models">模型名称</label>
              <button
                type="button"
                disabled={Boolean(pending)}
                className="bs-link"
                onClick={() => void run("list")}
              >
                {pending === "list" ? <Busy>读取中</Busy> : "获取模型列表"}
              </button>
            </div>
            <textarea
              id="bs-provider-models"
              rows={2}
              required
              placeholder="每行一个，第一行用作默认模型"
              value={models}
              onChange={(e) => {
                setModels(e.target.value)
                setResult("")
              }}
            />
            {available.length > 0 && (
              <div className="bs-provider-choices">
                {available.map((id) => (
                  <button
                    key={id}
                    className="bs-pick"
                    type="button"
                    aria-pressed={updated.models.includes(id)}
                    onClick={() =>
                      setModels(
                        (updated.models.includes(id)
                          ? updated.models.filter((m) => m !== id)
                          : [...updated.models, id]
                        ).join("\n"),
                      )
                    }
                  >
                    {id}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="bs-plain-line">
            <span>支持图片输入</span>
            <Switch
              on={profile.vision ?? true}
              label="模型支持图片输入"
              change={(vision) => change({ vision })}
            />
          </div>
          <details className="bs-provider-extra">
            <summary>请求头、上下文与计价</summary>
            <label>
              自定义请求头 / JSON
              <input
                type={show ? "text" : "password"}
                aria-label="自定义请求头"
                autoComplete="new-password"
                spellCheck={false}
                placeholder={profile.hasHeaders ? "已保存，留空沿用，输入 {} 清空" : '{"X-Header":"value"}'}
                value={headers}
                onChange={(e) => setHeaders(e.target.value)}
              />
            </label>
            <div className="bs-numeric-settings">
              {(
                [
                  ["context", "上下文窗口 / Tokens"],
                  ["compact", "自动压缩阈值 / Tokens"],
                  ["priceIn", "输入单价 / 每百万 Tokens（美元）"],
                  ["priceOut", "输出单价 / 每百万 Tokens（美元）"],
                ] as const
              ).map(([name, label]) => (
                <label key={name}>
                  {label}
                  <input
                    type="number"
                    min={name.startsWith("price") ? 0 : 1}
                    step={name.startsWith("price") ? "any" : 1}
                    placeholder={name.startsWith("price") ? "不估算" : "跟随模型"}
                    value={profile[name] ?? ""}
                    onChange={(e) =>
                      change({ [name]: e.target.value === "" ? undefined : Number(e.target.value) })
                    }
                  />
                </label>
              ))}
            </div>
          </details>
          <div className="bs-actions">
            <button
              type="button"
              className="bs-link"
              disabled={!!pending || !updated.models.length}
              onClick={() => void run("testTool")}
            >
              {pending === "testTool" ? "检查中…" : "检查工具调用"}
            </button>
            <button
              type="button"
              className="bs-link"
              disabled={!!pending || !updated.models.length}
              onClick={() => void run("testVision")}
            >
              {pending === "testVision" ? "检查中…" : "检查图片输入"}
            </button>
          </div>
          <small>
            每次检查只向首个模型发送一条请求，可能产生费用。图片检查使用 Studio 图标，工具检查不执行本机命令。
          </small>
          {targetChange && state.messages.length > 0 && (
            <p className="bs-inline-note">保存将切换到此服务。继续当前对话时，历史消息可能发送给新供应商。</p>
          )}
          {(result || state.toast?.error) && (
            <p className="bs-inline-note" role="status">
              {result || state.toast?.message}
            </p>
          )}
        </div>
        <div className="bs-actions bs-modal-foot">
          <button
            className="bs-btn"
            type="button"
            disabled={Boolean(pending) || !updated.models.length}
            onClick={() => void run("test")}
          >
            {pending === "test" ? <Busy>测试中</Busy> : "测试连接"}
          </button>
          <div className="bs-grow" />
          <button className="bs-btn" type="button" onClick={close} disabled={!!pending}>
            取消
          </button>
          <button className="bs-btn bs-black" disabled={!!pending}>
            {pending === "save" ? "正在保存" : targetChange ? "保存并使用" : "保存"}
          </button>
        </div>
      </form>
    </Modal>
  )
}

export function Accounts(props: ViewProps) {
  const { state, actions } = props
  const { account, settings: s, busy } = state
  const [edit, setEdit] = useState<Provider>()
  const [remove, setRemove] = useState<Provider>()
  const [next, setNext] = useState<{ name: string; commit: () => void }>()
  const busySwitch = busy || !!account.pending
  const choose = (target: Provider | "chatgpt" | "login") => {
    const name = typeof target === "string" ? "ChatGPT" : target.name
    const commit = () => {
      if (target === "login") void actions.login()
      else if (target === "chatgpt") actions.patch({ provider: "chatgpt", model: "" })
      else actions.patch({ provider: target.id, model: target.models[0] || "" })
    }
    if (state.messages.length) setNext({ name, commit })
    else commit()
  }
  const current = s.profiles.find((p) => p.id === s.provider)
  return (
    <>
      <section className="bs-settings-group">
        <div className="bs-section-top">
          <h3>ChatGPT</h3>
        </div>
        <div className="bs-provider">
          <CircleUserRound size={25} />
          <div>
            <strong>{account.loggedIn ? account.label || "已登录" : "使用 ChatGPT 继续"}</strong>
            <p>
              {account.loggedIn
                ? account.plan || "已连接 ChatGPT 账号"
                : "在浏览器中登录，授权后使用账号可用的模型额度。"}
            </p>
          </div>
          <div className="bs-actions">
            {account.pending ? (
              <>
                <Busy>等待授权</Busy>
                <button className="bs-btn" onClick={() => void actions.cancelLogin()}>
                  取消登录
                </button>
              </>
            ) : account.loggedIn ? (
              <>
                {s.provider === "chatgpt" ? (
                  <span className="bs-tag">
                    <Check size={13} />
                    当前服务
                  </span>
                ) : (
                  <button className="bs-btn bs-black" disabled={busySwitch} onClick={() => choose("chatgpt")}>
                    切换使用
                  </button>
                )}
                <button className="bs-link" disabled={busySwitch} onClick={() => choose("login")}>
                  重新授权
                </button>
                <button className="bs-link" disabled={busySwitch} onClick={() => void actions.logout()}>
                  退出登录
                </button>
              </>
            ) : (
              <>
                {account.registered && (
                  <button className="bs-link" disabled={busy} onClick={() => void actions.login(true)}>
                    使用其他账号
                  </button>
                )}
                <button className="bs-btn bs-black" disabled={busy} onClick={() => choose("login")}>
                  登录
                  <ArrowRight size={15} />
                </button>
              </>
            )}
          </div>
        </div>
      </section>
      <section className="bs-settings-group">
        <div className="bs-section-top">
          <h3>API 供应商</h3>
          <button
            className="bs-btn"
            disabled={busySwitch}
            onClick={() =>
              setEdit({
                id: crypto.randomUUID(),
                url: "",
                name: "",
                models: [],
                hasKey: false,
                hasHeaders: false,
                vision: true,
              })
            }
          >
            <Plus size={15} />
            添加供应商
          </button>
        </div>
        {!s.profiles.length && (
          <p className="bs-setting-empty">
            <Cloud size={22} />
            添加兼容 Responses API 的服务，保存后可在这里切换。
          </p>
        )}
        {s.profiles.map((item) => (
          <div key={item.id} className="bs-provider">
            <KeyRound size={21} />
            <div>
              <strong>{item.name}</strong>
              <p>{item.url}</p>
              <small>
                {item.models.length} 个模型{item.hasKey ? " / 已保存密钥" : ""}
                {item.hasHeaders ? " / 已配置请求头" : ""}
              </small>
            </div>
            <div className="bs-actions">
              {current?.id === item.id ? (
                <span className="bs-tag">
                  <Check size={13} />
                  当前服务
                </span>
              ) : (
                <button className="bs-btn bs-black" disabled={busySwitch} onClick={() => choose(item)}>
                  切换使用
                </button>
              )}
              <IconButton
                label={`编辑 ${item.name}`}
                disabled={busySwitch}
                icon={PencilLine}
                onClick={() => setEdit(item)}
              />
              <IconButton
                label={`移除 ${item.name}`}
                disabled={busySwitch}
                icon={Trash2}
                onClick={() => setRemove(item)}
              />
            </div>
          </div>
        ))}
        <p className="bs-footnote">密钥与请求头保存在本机。模型服务中断时不会自动切换到其他付费渠道。</p>
      </section>
      {edit && <ProviderEditor start={edit} props={props} close={() => setEdit(undefined)} />}
      {next && (
        <Confirm
          title={`切换到 ${next.name}？`}
          body="继续当前对话时，历史消息可能发送给新供应商。若希望分开处理，请先新建对话。"
          verb="继续"
          cancel={() => setNext(undefined)}
          confirm={() => {
            setNext(undefined)
            next.commit()
          }}
        />
      )}
      {remove && (
        <Confirm
          danger
          title="移除供应商？"
          body={`将删除「${remove.name}」的本地配置及对应凭据。${remove.id === s.provider ? "当前服务会切换到 ChatGPT，继续对话时历史消息可能发送给该服务。" : ""}`}
          verb="移除"
          confirm={() => {
            setRemove(undefined)
            void actions.removeProvider(remove.id)
          }}
          cancel={() => setRemove(undefined)}
        />
      )}
    </>
  )
}
