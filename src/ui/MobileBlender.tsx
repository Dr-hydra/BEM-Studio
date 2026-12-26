import { useEffect, useRef, useState } from "react"
import { Aperture, Box, ChevronRight, CopyPlus, FolderOpen } from "lucide-react"
import { mobile } from "../mobile"
import type { StudioProps } from "../model"
import { Busy, Modal, bytes } from "./common"

export type LocalScene = {
  name: string
  objects: number
  backend?: "headless"
  version?: string
  saved?: boolean
  source?: string
  renderer?: string
  thumbnail?: string
  warning?: string
  backgroundWarning?: string
  copy?: { path: string; bytes: number }
}

export function sceneTitle(scene: LocalScene) {
  if (scene.source) return "已打开工作副本 · " + scene.source
  return scene.saved ? "已恢复后台场景" : "初始场景"
}

function suggestedName(project: string, file?: string) {
  const name = (file ?? project).replace(/\.blend$/i, "")
  const version = /^(.*\d+\.\d+\.)(\d+)(.*)$/.exec(name)
  return version ? version[1] + (Number(version[2]) + 1) + version[3] + ".blend" : name + "-0.0.1.blend"
}

const commands = {
  scene: "读取场景",
  sceneOpen: "打开工作副本",
  sceneCopy: "另存副本",
  sceneThumbnail: "生成预览",
}

export function MobileBlender({
  state,
  actions,
  file,
}: StudioProps & { file?: { name: string; path: string } }) {
  const [show, setShow] = useState(false)
  const [scene, setScene] = useState<LocalScene>()
  const [error, setError] = useState("")
  const [pending, setPending] = useState("")
  const [name, setName] = useState(() => suggestedName(state.workspace?.name ?? "模型", file?.name))
  const mounted = useRef(true)
  const workspace = state.workspace
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  if (!workspace) return null
  const disabled = !!pending || state.busy
  async function run(action: keyof typeof commands) {
    if (disabled || !workspace) return
    setPending(commands[action])
    setError("")
    try {
      const target = name.trim()
      const params: Record<string, string> = {}
      if (action === "sceneCopy") {
        if (!target || /[/\\:]/.test(target)) throw Error("请填写文件名，副本会保存到工作区根目录。")
        params.path = /\.blend$/i.test(target) ? target : target + ".blend"
      } else if (action === "sceneOpen" && file) params.path = file.path
      const result = await mobile<LocalScene | null>(action, params, workspace.id)
      if (!result) return
      setScene(result)
      if (result.copy) {
        const copy = result.copy
        setName(suggestedName(workspace.name, copy.path))
        actions.notify("已另存 " + copy.path + " · " + bytes(copy.bytes))
        if (mounted.current) {
          setShow(false)
          await actions.browse()
        }
      } else if (action === "sceneOpen") actions.notify("已载入工作副本，原文件保持不变。")
    } catch (e) {
      setError(String(e))
      if (!mounted.current) actions.notify(String(e), true)
    } finally {
      setPending("")
    }
  }
  return (
    <>
      <button
        className="bs-scene-entry"
        onClick={() => {
          if (!pending) {
            setScene(undefined)
            setError("")
          }
          setShow(true)
        }}
      >
        <Box size={17} />
        <strong>后台 Blender</strong>
        <span>{pending || (file ? "打开工作副本" : "预览与另存")}</span>
        <ChevronRight size={15} />
      </button>
      {show && (
        <Modal title="后台 Blender" subheading={workspace.name} close={() => setShow(false)}>
          <div className="bs-modal-body bs-scene">
            {file && (
              <button className="bs-btn bs-yellow" disabled={disabled} onClick={() => void run("sceneOpen")}>
                <FolderOpen size={16} />
                <span>打开 {file.name} 的副本</span>
              </button>
            )}
            <p>
              {file
                ? "下方操作针对当前后台场景。打开上面的文件后，才会切换场景。"
                : "读取本工作区最后一次成功保存的场景。无需打开外部 Blender。"}
            </p>
            <div className="bs-actions">
              <button className="bs-btn" disabled={disabled} onClick={() => void run("scene")}>
                读取场景
              </button>
              <button
                className="bs-btn bs-black"
                disabled={disabled}
                onClick={() => void run("sceneThumbnail")}
              >
                <Aperture size={16} /> 生成预览
              </button>
            </div>
            {state.busy && <p>创作任务正在运行，结束后可读取最新场景。</p>}
            {pending && <Busy>正在{pending}，首次加载可能需要一些时间</Busy>}
            {error && (
              <p role="alert" className="bs-mobile-error">
                {error}
              </p>
            )}
            {scene && !pending && (
              <div className="bs-inline-note" role="status">
                <strong>
                  {scene.name} · {scene.objects} 个对象
                </strong>
                <p>
                  {sceneTitle(scene)}
                  {scene.renderer === "solid" ? " · 白模预览" : ""}
                </p>
                {scene.warning && <p className="bs-mobile-error">{scene.warning}</p>}
                {scene.backgroundWarning && <p>系统未允许后台运行。操作时请保持 Studio 在前台。</p>}
                {scene.thumbnail && (
                  <img src={"data:image/png;base64," + scene.thumbnail} alt="后台 Blender 当前场景" />
                )}
              </div>
            )}
            <label>
              将当前场景另存到工作区根目录
              <input
                value={name}
                spellCheck={false}
                autoCapitalize="none"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <button
              className="bs-btn"
              disabled={disabled || !name.trim()}
              onClick={() => void run("sceneCopy")}
            >
              <CopyPlus size={16} /> 另存副本
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
