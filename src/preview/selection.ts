// Selection and texture binding adapted from Better Endfield's DSH preview.
// Expressions are data only. Never evaluate author-provided strings as code.
export type Condition =
  boolean | { eq: [string, string] } | { all: Condition[] } | { any: Condition[] } | { not: Condition }

export type Option = { id: string; name?: string }
export type OptionGroup = Option & { choices: Option[]; default?: string; available_when?: Condition }
export type Parameter = Option & {
  min: number
  max: number
  step?: number
  default?: number
  neutral: number
  available_when?: Condition
}
export type TextureInfo = {
  payload: number
  original_name: string
  width: number
  height: number
  mips: number
  format: number
  srgb: boolean
  semantic?: string
}
type TextureRef = number | { slot: string }
type Material = { material_slot: number; material_name: string; textures: TextureRef[] }
type Params<T> = Record<string, { parameter: string; range: [T, T] }>
export type Color = [number, number, number, number]
export type Draw = Material & {
  count: number
  indices?: number
  start?: number
  when?: Condition
  material_component: number
  material_overrides?: {
    floats?: Record<string, number>
    colors?: Record<string, Color>
    vectors?: Record<string, Color>
    enable_keywords?: string[]
  }
  material_parameter_bindings?: { floats?: Params<number>; colors?: Params<Color> }
}
export type Descriptor = {
  nativeTarget?: number
  vertex_count: number
  index_size: number
  indices?: number
  index_count?: number
  streams: { payload: number; stride: number }[]
  attributes: number[][]
  draws: Draw[]
}
export type MorphKey = { value: number; neutral?: boolean; payload?: number; count?: number }
export type Channel = { mesh: number; parameter: string; frames: MorphKey[] }
type Operation = {
  operation: "keep" | "hide" | "replace"
  mesh?: number
  when?: Condition
  material_overrides?: Material[]
}
type Component = {
  mesh_name: string
  resource?: string
  nativeMaterials?: ({ texture: number; uv: Color } | null)[]
}
export type Manifest = {
  target: { components: Component[]; resources?: Option[] }
  meshes: Descriptor[]
  textures: TextureInfo[]
  appearances?: (Option & { components: (Operation & { target: number })[] })[]
  default_appearance_id?: string
  component_rules?: { target: number; candidates: Operation[] }[]
  texture_slots?: { id: string; candidates: { texture: number | null; when?: Condition }[] }[]
  option_groups?: OptionGroup[]
  selection_constraints?: Condition[]
  parameters?: Parameter[]
  mesh_deformations?: Channel[]
}
export type Opened = {
  stamp: string
  format: string
  manifest: Manifest
  native: {
    status: "unavailable" | "unmatched" | "invalid" | "partial" | "ready"
    version?: string
    message?: string
    meshes?: number
  }
}
export type Controls = {
  options: Record<string, string>
  values: Record<string, number>
  appearance?: string
  resource?: string
}
export type ActiveMesh = { id: number; name: string; descriptor: Descriptor; draws: ActiveDraw[] }
export type ActiveDraw = {
  source: Draw
  texture?: number
  uv?: Color
}
export type Plan = {
  meshes: ActiveMesh[]
  missing: number
  valid: boolean
  groups: OptionGroup[]
  parameters: Parameter[]
}

export function defaults(m: Manifest): Controls {
  return {
    appearance: m.default_appearance_id ?? m.appearances?.[0]?.id,
    resource: m.target.resources?.[0]?.id,
    options: Object.fromEntries(
      (m.option_groups ?? []).map((g) => [g.id, g.default ?? g.choices[0]?.id]),
    ),
    values: Object.fromEntries((m.parameters ?? []).map((p) => [p.id, p.default ?? p.neutral])),
  }
}

function evalWhen(w: Condition | undefined, state: Map<string, string>, depth = 0): boolean {
  if (w === undefined || w === true) return true
  if (!w || depth > 16 || typeof w !== "object") return false
  if ("eq" in w) return state.has(w.eq[0]) && state.get(w.eq[0]) === w.eq[1]
  if ("all" in w) return w.all.every((c) => evalWhen(c, state, depth + 1))
  if ("any" in w) return w.any.some((c) => evalWhen(c, state, depth + 1))
  if ("not" in w) return !evalWhen(w.not, state, depth + 1)
  return false
}

function albedo(
  refs: TextureRef[],
  slots: Map<string, number | null>,
  textures: TextureInfo[],
  native?: number,
): number | undefined {
  const candidates = refs
    .map((ref) => (typeof ref === "number" ? ref : slots.get(ref.slot)))
    .filter((i): i is number => i != null && !!textures[i] && textures[i].semantic !== "normal")
  // Exact native identity wins, then diffuse naming or an authored sRGB map.
  const original = native === undefined ? null : textures[native]?.original_name
  const named =
    candidates.find((i) => textures[i].original_name === original) ??
    candidates.find((i) =>
      /(?:_D|_BaseMap|_Diffuse|_Albedo|_BaseColor)(?:$|[_.])/i.test(textures[i].original_name),
    )
  return (
    named ??
    candidates.find(
      (i) => textures[i].srgb && !/_(?:N|M|P|AO|Mask|Normal)$/i.test(textures[i].original_name),
    ) ??
    native ??
    candidates.find((i) => !/_(?:N|M|P|AO|Mask|Normal)$/i.test(textures[i].original_name))
  )
}

export function makePlan(m: Manifest, controls: Controls): Plan {
  const state = new Map<string, string>()
  const enabled = (when?: Condition) => evalWhen(when, state)
  // Keep hidden group values in controls. Their eq predicates must be false
  // until the parent choice makes the group available again.
  const groups = (m.option_groups ?? []).filter((g) => {
    if (!enabled(g.available_when)) return false
    state.set(g.id, controls.options[g.id])
    return true
  })
  const parameters = (m.parameters ?? []).filter((p) => enabled(p.available_when))
  const valid = (m.selection_constraints ?? []).every(enabled)
  if (!valid) return { meshes: [], missing: 0, valid, groups, parameters }
  const ops = new Map<number, Operation>()
  const slots = new Map<string, number | null>()
  for (const slot of m.texture_slots ?? [])
    slots.set(slot.id, slot.candidates.find((c) => enabled(c.when))?.texture ?? null)
  if (m.appearances) {
    const selection = m.appearances.find((a) => a.id === controls.appearance)
    for (const item of selection?.components ?? []) ops.set(item.target, item)
  } else {
    for (const rule of m.component_rules ?? []) {
      const op = rule.candidates.find((c) => enabled(c.when))
      if (op) ops.set(rule.target, op)
    }
  }
  const native = new Map<number, number>()
  m.meshes.forEach((mesh, id) => {
    if (mesh.nativeTarget != null) native.set(mesh.nativeTarget, id)
  })
  let missing = 0
  const meshes = new Map<number, ActiveMesh>()
  m.target.components.forEach((target, index) => {
    if (target.resource && controls.resource && target.resource !== controls.resource) return
    const op = ops.get(index)
    if (op?.operation === "hide") return
    const id = op?.operation === "replace" ? op.mesh : native.get(index)
    if (id == null || !m.meshes[id]) {
      missing++
      return
    }
    if (meshes.has(id)) return
    const descriptor = m.meshes[id]
    const draws = descriptor.draws
      .filter((d) => enabled(d.when) && d.count > 0)
      .map((source) => {
        const mat =
          m.target.components[source.material_component]?.nativeMaterials?.[source.material_slot]
        const over =
          op?.operation === "keep"
            ? op.material_overrides?.find(
                (o) =>
                  o.material_slot === source.material_slot && o.material_name === source.material_name,
              )
            : undefined
        const texture = albedo(over?.textures ?? source.textures ?? [], slots, m.textures, mat?.texture)
        const vectors = source.material_overrides?.vectors
        const uv = vectors?._BaseMap_ST ?? vectors?._MainTex_ST ?? mat?.uv
        return { source, texture, uv }
      })
    if (draws.length > 256) throw new Error("选中的网格超过 256 个绘制段")
    if (draws.length) meshes.set(id, { id, descriptor, draws, name: target.mesh_name || "网格 " + id })
  })
  return { meshes: [...meshes.values()], missing, valid, groups, parameters }
}

export function parametersFor(m: Manifest, plan: Plan, values: Record<string, number>) {
  const enabled = new Set(plan.parameters.map((p) => p.id))
  return new Map(
    (m.parameters ?? []).map((p) => {
      const v = enabled.has(p.id) ? (values[p.id] ?? p.neutral) : p.neutral
      return [p.id, { v, t: p.min === p.max ? 0 : (v - p.min) / (p.max - p.min) }]
    }),
  )
}

export type ResolvedParameters = ReturnType<typeof parametersFor>

export function baseColor(draw: Draw, params: ResolvedParameters): Color {
  const staticColors = draw.material_overrides?.colors
  const colors = draw.material_parameter_bindings?.colors
  const binding = colors?._BaseColor ?? colors?._Color
  const t = binding ? params.get(binding.parameter)?.t : undefined
  if (binding && t !== undefined) {
    const [a, b] = binding.range
    return [0, 1, 2, 3].map((i) => a[i] + (b[i] - a[i]) * t) as Color
  }
  return staticColors?._BaseColor ?? staticColors?._Color ?? [1, 1, 1, 1]
}

export function scalar(draw: Draw, params: ResolvedParameters, key: string) {
  const binding = draw.material_parameter_bindings?.floats?.[key]
  const t = binding ? params.get(binding.parameter)?.t : undefined
  if (binding && t !== undefined) {
    const [a, b] = binding.range
    return a + (b - a) * t
  }
  return draw.material_overrides?.floats?.[key]
}
