import { describe, expect, it } from "vitest"
import { defaults, makePlan, parametersFor, type Manifest } from "./selection"
import { addChannel, geometryFor, parseFrame } from "./geometry"
import { shade, surface } from "./material"

function sample(): Manifest {
  return {
    target: { components: [{ mesh_name: "cape" }] },
    option_groups: [
      { id: "cape", choices: [{ id: "off" }, { id: "on" }], default: "on" },
      { id: "color", available_when: { eq: ["cape", "on"] }, choices: [{ id: "red" }, { id: "blue" }] },
    ],
    component_rules: [{ target: 0, candidates: [{ operation: "replace", mesh: 0 }] }],
    textures: [0, 1].map((payload) => ({
      payload,
      width: 1,
      height: 1,
      mips: 1,
      srgb: true,
      format: 4,
      original_name: "cape_D",
    })),
    texture_slots: [
      {
        id: "main",
        candidates: [
          { when: { eq: ["color", "blue"] }, texture: 1 },
          { when: { not: { eq: ["color", "blue"] } }, texture: 0 },
        ],
      },
    ],
    parameters: [
      {
        id: "length",
        neutral: 0,
        default: 300,
        min: 0,
        max: 1000,
        available_when: { eq: ["cape", "on"] },
      },
    ],
    meshes: [
      {
        vertex_count: 3,
        index_size: 2,
        indices: 2,
        streams: [{ stride: 12, payload: 3 }],
        attributes: [[0, 0, 3, 0, 0]],
        draws: [
          {
            start: 3,
            count: 3,
            material_slot: 0,
            material_component: 0,
            material_name: "cloth",
            textures: [{ slot: "main" }],
          },
        ],
      },
    ],
  }
}

describe("BEM 静态预览", () => {
  it("求值时排除隐藏选项，重新显示后恢复贴图和滑条", () => {
    const m = sample()
    const s = defaults(m)
    s.options.color = "blue"
    const texture = () => makePlan(m, s).meshes[0].draws[0].texture
    expect(texture()).toBe(1)
    s.options.cape = "off"
    expect(makePlan(m, s).groups.map((g) => g.id)).toEqual(["cape"])
    expect(texture()).toBe(0)
    expect(parametersFor(m, makePlan(m, s), s.values).get("length")?.v).toBe(0)
    s.options.cape = "on"
    expect(texture()).toBe(1)
    expect(parametersFor(m, makePlan(m, s), s.values).get("length")?.v).toBe(300)
    m.selection_constraints = [false]
    expect(makePlan(m, s).valid).toBe(false)
  })

  it("按共享索引中的 start 读取，拒绝越界索引", async () => {
    const m = sample()
    const settings = defaults(m)
    const plan = makePlan(m, settings)
    const entry = plan.meshes[0]
    const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])
    const data = new Uint16Array([0, 0, 0, 2, 1, 0])
    const read = async (index: number) => (index === 2 ? data.buffer : positions.buffer)
    const { geometry } = await geometryFor(entry, [], read)
    expect(Array.from(geometry.index!.array)).toEqual([2, 1, 0])
    const draw = entry.draws[0]
    const material = surface(draw)
    const params = parametersFor(m, plan, settings.values)
    for (const mode of ["textured", "wire", "solid", "textured"] as const) {
      shade(material, draw, params, mode)
      expect(material.wireframe).toBe(false)
      expect(material.depthWrite).toBe(true)
      expect(material.polygonOffset).toBe(mode === "wire")
    }
    material.dispose()
    geometry.dispose()
    data[4] = 3
    await expect(geometryFor(entry, [], read)).rejects.toThrow(/顶点/)
  })

  it("按两端帧插值形变并拒绝错误的顶点编号", () => {
    const desc = new TextEncoder().encode(JSON.stringify({ count: 1, encoding: "sparse-position-f32" }))
    const raw = new ArrayBuffer(20 + desc.length)
    new Uint8Array(raw, 4).set(desc)
    const view = new DataView(raw)
    view.setUint32(0, desc.length, true)
    view.setUint32(4 + desc.length, 1, true)
    view.setFloat32(8 + desc.length, 0.5, true)
    const pos = new Float32Array([0, 0, 0, 1, 0, 0])
    addChannel(pos, [{ value: 0 }, { value: 1000, data: parseFrame(raw, 2) }], 500)
    expect(Array.from(pos)).toEqual([0, 0, 0, 1.25, 0, 0])
    expect(() => parseFrame(raw, 1)).toThrow(/索引/)
  })
})
