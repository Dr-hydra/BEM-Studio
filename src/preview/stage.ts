import { invoke } from "@tauri-apps/api/core"
import { android } from "../mobile"
import {
  Box3,
  Group,
  LessDepth,
  Mesh,
  MeshBasicMaterial,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
  type Texture,
} from "three"
import { OrbitControls } from "three/addons/controls/OrbitControls.js"
import { geometryFor, type ReadPayload } from "./geometry"
import { shade, surface, upload, type Mode } from "./material"
import type { ActiveMesh, Opened, Plan, ResolvedParameters } from "./selection"

type Geometry = Awaited<ReturnType<typeof geometryFor>>
type Item = {
  entry: ActiveMesh
  object: Mesh<Geometry["geometry"], ReturnType<typeof surface>[]>
  deform: Geometry["deform"]
}
export type Status = {
  phase: "geometry" | "texture" | "ready"
  vertices: number
  triangles: number
  loaded: number
  total: number
  errors: string[]
}
export const initialStatus: Status = {
  phase: "geometry",
  vertices: 0,
  triangles: 0,
  loaded: 0,
  total: 0,
  errors: [],
}

export class Stage {
  private renderer: WebGLRenderer
  private scene = new Scene()
  private camera = new PerspectiveCamera(35, 1, 0.01, 100)
  private model = new Group()
  private controls: OrbitControls
  private observer: ResizeObserver
  private items: Item[] = []
  private textures = new Map<number, Texture>()
  private hidden = new Set<number>()
  private params: ResolvedParameters = new Map()
  private mode: Mode = "textured"
  private edges = new MeshBasicMaterial({
    wireframe: true,
    color: 0x32464b,
    transparent: true,
    opacity: 0.38,
    // Adjacent triangles share edges. Draw one copy at each depth instead of
    // accumulating alpha on every coincident edge.
    depthFunc: LessDepth,
    depthWrite: true,
  })
  private status: Status = { ...initialStatus, errors: [] }
  private revision = 0
  private closed = false
  private fitted = false
  private frame = 0
  private path: string
  private opened: Opened
  private notify: (s: Status) => void

  constructor(canvas: HTMLCanvasElement, path: string, opened: Opened, notify: (s: Status) => void) {
    this.path = path
    this.opened = opened
    this.notify = notify
    this.renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true })
    this.scene.add(this.model)
    this.camera.position.set(0, 0, 3)
    this.controls = new OrbitControls(this.camera, canvas)
    this.controls.screenSpacePanning = true
    this.controls.addEventListener("change", this.invalidate)
    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(canvas)
    this.resize()
  }

  private resize() {
    const { clientWidth: w, clientHeight: h } = this.renderer.domElement
    if (!w || !h || this.closed) return
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
    this.renderer.setSize(w, h, false)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.invalidate()
  }

  private invalidate = () => {
    if (this.closed || this.frame) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      if (!this.closed) this.draw()
    })
  }

  private draw() {
    this.renderer.render(this.scene, this.camera)
    if (this.mode !== "wire") return
    // Keep the first pass's depth buffer. Three reuses the mesh attributes
    // and cached wire indices, including edits from morph sliders.
    const clear = this.renderer.autoClear
    this.renderer.autoClear = false
    this.scene.overrideMaterial = this.edges
    try {
      this.renderer.render(this.scene, this.camera)
    } finally {
      this.scene.overrideMaterial = null
      this.renderer.autoClear = clear
    }
  }

  private remove(items: Item[]) {
    for (const { object } of items) {
      this.model.remove(object)
      object.geometry.dispose()
      for (const m of object.material) m.dispose()
    }
    this.renderer.renderLists.dispose()
  }

  dispose() {
    this.closed = true
    this.revision++
    cancelAnimationFrame(this.frame)
    this.observer.disconnect()
    this.controls.removeEventListener("change", this.invalidate)
    this.controls.dispose()
    this.remove(this.items)
    this.items = []
    for (const texture of this.textures.values()) texture.dispose()
    this.textures.clear()
    this.edges.dispose()
    this.renderer.dispose()
    // StrictMode immediately reuses the same connected canvas in development.
    const { domElement } = this.renderer
    queueMicrotask(() => {
      if (!domElement.isConnected) this.renderer.forceContextLoss()
    })
  }

  private report(patch: Partial<Status> = {}) {
    this.status = { ...this.status, ...patch }
    if (!this.closed) this.notify(this.status)
  }

  private reader(version: number): ReadPayload {
    return async (index, texture) => {
      if (version !== this.revision) throw new Error("预览已更新")
      if (!Number.isSafeInteger(index) || index < 0) throw new Error("数据块索引无效")
      const request = {
        path: this.path,
        stamp: this.opened.stamp,
        index,
        texture: texture ?? null,
      }
      if (android) {
        const key = crypto.randomUUID()
        const next = (offset: number) =>
          invoke<ArrayBuffer | number[]>("bem_payload", { ...request, chunk: [key, offset] })
        let output: Uint8Array<ArrayBuffer> | undefined
        let offset = 0
        try {
          do {
            const packet = new Uint8Array(await next(offset))
            if (version !== this.revision) throw new Error("预览已更新")
            const total = new DataView(packet.buffer).getUint32(0, true)
            if (!output) output = new Uint8Array(total)
            if (total !== output.length || (packet.length <= 4 && total > 0))
              throw new Error("数据块传输不完整")
            output.set(packet.subarray(4), offset)
            offset += packet.length - 4
          } while (offset < output.length)
          return output.buffer
        } catch (error) {
          void next(-1).catch(() => {})
          throw error
        }
      }
      const response = await invoke<ArrayBuffer | number[]>("bem_payload", request)
      if (version !== this.revision) throw new Error("预览已更新")
      return response instanceof ArrayBuffer ? response : new Uint8Array(response).buffer
    }
  }

  async load(plan: Plan) {
    const version = ++this.revision
    const read = this.reader(version)
    this.report({ ...initialStatus, errors: [] })
    const needed = new Set<number>()
    const issues: string[] = []
    const channels = this.opened.manifest.mesh_deformations ?? []
    const previous = new Map(this.items.map((item) => [item.entry.id, item]))
    const next: Item[] = []
    const allocated: Item[] = []
    // A texture switch needs no new mesh data. Retain unchanged draws and
    // leave the current geometry visible until the next selection is ready.
    for (const entry of plan.meshes) {
      if (this.revision !== version) break
      const old = previous.get(entry.id)
      if (
        old &&
        entry.draws.length === old.entry.draws.length &&
        entry.draws.every((d, i) => old.entry.draws[i].source === d.source)
      ) {
        previous.delete(entry.id)
        next.push({ ...old, entry })
        continue
      }
      // Serial reads keep the IPC working set bounded. A shared stream or
      // BEM 1.0 index payload is fetched once per mesh.
      const raw = new Map<number, Promise<ArrayBuffer>>()
      try {
        const { geometry, deform } = await geometryFor(entry, channels, (i) => {
          if (!raw.has(i)) raw.set(i, read(i))
          return raw.get(i)!
        })
        if (this.revision !== version) {
          geometry.dispose()
          break
        }
        let materials
        try {
          materials = entry.draws.map(surface)
        } catch (err) {
          geometry.dispose()
          throw err
        }
        const item = { entry, object: new Mesh(geometry, materials), deform }
        allocated.push(item)
        next.push(item)
      } catch (err) {
        issues.push(entry.name + " · " + String(err))
      }
    }
    if (this.revision !== version) {
      this.remove(allocated)
      return
    }
    this.remove([...previous.values()])
    this.items = next
    let triangles = 0,
      vertices = 0
    for (const { entry, object } of next) {
      for (const draw of entry.draws) if (draw.texture != null) needed.add(draw.texture)
      vertices += entry.descriptor.vertex_count
      triangles += (object.geometry.index?.count ?? 0) / 3
      if (!object.parent) this.model.add(object)
    }
    for (const [id, map] of this.textures) {
      if (!needed.has(id)) {
        map.dispose()
        this.textures.delete(id)
      }
    }
    this.model.rotation.set(0, 0, 0)
    this.model.updateMatrixWorld()
    const dimensions = new Box3().setFromObject(this.model).getSize(new Vector3())
    // DSH uses a 5% tolerance to distinguish Y-up and Z-up packages.
    if (dimensions.z > dimensions.y * 1.05) this.model.rotation.x = -Math.PI / 2
    this.apply(this.params, this.mode, this.hidden)
    if (!this.fitted) this.focus()
    const todo = [...needed].filter((id) => !this.textures.has(id))
    this.report({
      vertices,
      triangles,
      loaded: this.textures.size,
      total: needed.size,
      errors: [...issues],
      phase: "texture",
    })
    // Narrow upload queue. Reload a texture only if no active draw retains it.
    const worker = async () => {
      while (todo.length && this.revision === version) {
        const id = todo.shift()!
        const info = this.opened.manifest.textures[id]
        try {
          const texture = await upload(this.renderer, info, id, read)
          if (this.revision !== version) {
            texture.dispose()
            return
          }
          this.textures.set(id, texture)
          this.refreshMaterials()
        } catch (err) {
          if (this.revision !== version) return
          issues.push((info?.original_name ?? "贴图 " + id) + " · " + String(err))
        }
        this.report({ loaded: this.textures.size, errors: [...issues] })
      }
    }
    if (android) await worker()
    else await Promise.all([worker(), worker()])
    if (this.revision === version) this.report({ phase: "ready" })
  }

  apply(params: ResolvedParameters, mode: Mode, hidden: Set<number>) {
    this.params = params
    this.mode = mode
    this.hidden = hidden
    for (const { object, deform, entry } of this.items) {
      object.visible = !hidden.has(entry.id)
      deform(params)
    }
    this.refreshMaterials()
  }
  private refreshMaterials() {
    for (const { object, entry } of this.items) {
      object.material.forEach((m, i) => {
        const draw = entry.draws[i]
        shade(
          m,
          draw,
          this.params,
          this.mode,
          draw.texture == null ? undefined : this.textures.get(draw.texture),
        )
      })
    }
    this.invalidate()
  }

  focus(view: "front" | "back" | "side" | "default" = "default") {
    const bounds = new Box3()
    this.model.updateMatrixWorld()
    for (const { object } of this.items) if (object.visible) bounds.expandByObject(object)
    if (bounds.isEmpty()) return
    const center = bounds.getCenter(new Vector3())
    const size = bounds.getSize(new Vector3())
    const yaw = { front: 0, back: Math.PI, side: Math.PI / 2, default: 0.23 }[view]
    const x = Math.abs(Math.cos(yaw)) * size.x + Math.abs(Math.sin(yaw)) * size.z
    const z = Math.abs(Math.cos(yaw)) * size.z + Math.abs(Math.sin(yaw)) * size.x
    const extent = Math.max(0.01, size.y, x / this.camera.aspect)
    const distance = (0.55 * extent) / Math.tan((this.camera.fov * Math.PI) / 360) + z * 0.5
    this.camera.near = Math.max(distance / 10000, 0.00001)
    this.camera.far = distance * 100
    this.camera.updateProjectionMatrix()
    this.controls.minDistance = distance / 200
    this.controls.maxDistance = distance * 15
    this.controls.target.copy(center)
    this.camera.position
      .set(Math.sin(yaw), view === "default" ? 0.04 : 0, Math.cos(yaw))
      .multiplyScalar(distance)
      .add(center)
    this.controls.update()
    this.fitted = true
    this.invalidate()
  }

  async screenshot() {
    this.draw()
    return new Promise<Blob>((resolve, reject) =>
      this.renderer.domElement.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error("当前视口无法截图"))),
        "image/png",
      ),
    )
  }
  async copyImage() {
    const png = await this.screenshot()
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })])
  }
}
