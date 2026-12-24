// Convert the package's interleaved little-endian streams only for active
// meshes. Follow BEM 1.0's shared index ranges and 1.1+'s per-draw payloads.
import { BufferAttribute, BufferGeometry, DataUtils } from "three"
import type { ActiveMesh, Channel, Descriptor, MorphKey, ResolvedParameters } from "./selection"

export type ReadPayload = (index: number, texture?: number) => Promise<ArrayBuffer>

function coordinate(view: DataView, pos: number, f: number): number {
  switch (f) {
    case 0:
      return view.getFloat32(pos, true)
    case 1:
      return DataUtils.fromHalfFloat(view.getUint16(pos, true))
    case 2:
      return view.getUint8(pos) / 255
    case 3:
      return Math.max(-1, view.getInt8(pos) / 127)
    case 4:
      return view.getUint16(pos, true) / 65535
    case 5:
      return Math.max(-1, view.getInt16(pos, true) / 32767)
    case 6:
      return view.getUint8(pos)
    case 7:
      return view.getInt8(pos)
    case 8:
      return view.getUint16(pos, true)
    case 9:
      return view.getInt16(pos, true)
    case 10:
      return view.getUint32(pos, true)
    case 11:
      return view.getInt32(pos, true)
    default:
      throw new Error("顶点格式无法识别")
  }
}

async function attribute(mesh: Descriptor, semantic: number, dim: number, read: ReadPayload) {
  const spec = mesh.attributes.find((v) => v[0] === semantic)
  if (!spec) return null
  const [, f, n, index, offset] = spec
  const stream = mesh.streams[index]
  const bytes = [4, 2, 1, 1, 2, 2, 1, 1, 2, 2, 4, 4][f]
  const count = mesh.vertex_count
  if (
    !Number.isInteger(count) ||
    count < 1 ||
    count > 1048576 ||
    !stream ||
    !bytes ||
    n < dim ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(stream.stride) ||
    stream.stride < offset + dim * bytes ||
    stream.stride > 64
  )
    throw new Error("顶点布局不完整")
  const data = await read(stream.payload)
  if (data.byteLength < count * stream.stride) throw new Error("顶点数据缺失")
  const view = new DataView(data)
  const values = new Float32Array(count * dim)
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < dim; j++) {
      const v = coordinate(view, i * stream.stride + offset + j * bytes, f)
      if (!Number.isFinite(v)) throw new Error("顶点含非有限数值")
      values[i * dim + j] = v
    }
  }
  return values
}

type Sparse = { indices: Uint32Array; deltas: Float32Array }
export function parseFrame(data: ArrayBuffer, vertices: number): Sparse {
  const view = new DataView(data)
  const length = view.getUint32(0, true)
  if (length === 0 || length > 4096 || length + 4 > data.byteLength) throw new Error("形变数据头不完整")
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, length)))
  const count = header.count
  if (
    !Number.isInteger(count) ||
    count < 0 ||
    count > vertices ||
    4 + length + 16 * count !== data.byteLength
  )
    throw new Error("形变记录长度错误")
  const indices = new Uint32Array(count)
  const deltas = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    const base = 4 + length + 16 * i
    indices[i] = view.getUint32(base, true)
    if (indices[i] >= vertices) throw new Error("形变索引超过顶点范围")
    for (let j = 0; j < 3; j++) {
      const v = view.getFloat32(base + 4 + j * 4, true)
      if (!Number.isFinite(v)) throw new Error("形变记录含非有限值")
      deltas[i * 3 + j] = v
    }
  }
  return { indices, deltas }
}

type Frame = Pick<MorphKey, "value"> & { data?: Sparse }
function apply(target: Float32Array, frame: Frame, weight: number) {
  if (!frame.data || !weight) return
  const { indices, deltas } = frame.data
  for (let i = 0; i < indices.length; i++) {
    const pos = indices[i] * 3
    target[pos] += deltas[i * 3] * weight
    target[pos + 1] += deltas[i * 3 + 1] * weight
    target[pos + 2] += deltas[i * 3 + 2] * weight
  }
}

export function addChannel(target: Float32Array, frames: Frame[], value: number) {
  if (!frames.length) return
  const idx = frames.findIndex((k) => k.value >= value)
  if (idx <= 0) {
    apply(target, frames[idx < 0 ? frames.length - 1 : 0], 1)
    return
  }
  const a = frames[idx - 1],
    b = frames[idx]
  const t = (value - a.value) / (b.value - a.value)
  apply(target, a, 1 - t)
  apply(target, b, t)
}

export async function geometryFor(active: ActiveMesh, channels: Channel[], read: ReadPayload) {
  const { descriptor: mesh, draws } = active
  const positionData = await attribute(mesh, 0, 3, read)
  if (!positionData) throw new Error("网格缺少位置数据")
  const base = positionData
  const uv = await attribute(mesh, 4, 2, read)
  const count = draws.reduce((total, d) => total + d.source.count, 0)
  if (!Number.isInteger(count) || count < 3 || count > 16777216 || ![2, 4].includes(mesh.index_size)) {
    throw new Error("网格索引格式或数量异常")
  }
  const ArrayType = mesh.index_size === 4 ? Uint32Array : Uint16Array
  const indices = new ArrayType(count)
  const geometry = new BufferGeometry()
  let at = 0
  for (const [slot, { source: d }] of draws.entries()) {
    const id = d.indices ?? mesh.indices
    const first = d.indices === undefined ? (d.start ?? 0) : 0
    if (
      id == null ||
      !Number.isInteger(d.count) ||
      d.count < 1 ||
      d.count % 3 ||
      !Number.isInteger(first) ||
      first < 0
    )
      throw new Error("绘制段格式异常")
    const data = await read(id)
    if ((d.count + first) * mesh.index_size > data.byteLength) throw new Error("绘制段超出索引数据")
    const parts = new ArrayType(data, first * mesh.index_size, d.count)
    for (let i = 0; i < parts.length; i++)
      if (parts[i] >= mesh.vertex_count) throw new Error("索引所指顶点不存在")
    indices.set(parts, at)
    geometry.addGroup(at, d.count, slot)
    at += d.count
  }
  geometry.setIndex(new BufferAttribute(indices, 1))
  if (uv) geometry.setAttribute("uv", new BufferAttribute(uv, 2))
  const morphs = new Map<string, Frame[]>()
  const deltas = new Map<number, Sparse>()
  for (const channel of channels) {
    if (channel.mesh !== active.id) continue
    const frames: Frame[] = []
    for (const key of channel.frames) {
      if (key.neutral) {
        frames.push({ value: key.value })
        continue
      }
      if (key.payload === undefined) throw new Error("形变帧缺少数据")
      let data = deltas.get(key.payload)
      if (!data) {
        data = parseFrame(await read(key.payload), mesh.vertex_count)
        deltas.set(key.payload, data)
      }
      frames.push({ value: key.value, data })
    }
    morphs.set(
      channel.parameter,
      frames.sort((a, b) => a.value - b.value),
    )
  }
  const position = new BufferAttribute(morphs.size ? base.slice() : base, 3)
  geometry.setAttribute("position", position)
  geometry.computeVertexNormals()
  const last = new Map<string, number>()
  function deform(params: ResolvedParameters) {
    if (!morphs.size) return
    let dirty = false
    for (const id of morphs.keys()) {
      const v = params.get(id)?.v ?? 0
      if (v !== last.get(id)) {
        last.set(id, v)
        dirty = true
      }
    }
    if (!dirty) return
    const target = position.array as Float32Array
    target.set(base)
    for (const [id, frames] of morphs) addChannel(target, frames, last.get(id)!)
    position.needsUpdate = true
    geometry.computeVertexNormals()
    geometry.computeBoundingSphere()
    geometry.computeBoundingBox()
  }
  return { geometry, deform }
}
