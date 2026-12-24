// Lighting follows Better Endfield's DSH viewer in tools/CustomModel/dsh-plugin.
// The host supplies local pixels. No package shaders, UI or scripts are run.
import {
  CompressedTexture,
  DataTexture,
  DoubleSide,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  RepeatWrapping,
  RGBA_ASTC_4x4_Format,
  RGBA_ASTC_5x5_Format,
  RGBA_ASTC_6x6_Format,
  RGBA_BPTC_Format,
  RGBA_S3TC_DXT1_Format,
  RGBA_S3TC_DXT5_Format,
  ShaderMaterial,
  SRGBColorSpace,
  Vector4,
  type CompressedPixelFormat,
  type Texture,
  type WebGLRenderer,
} from "three"
import type { ReadPayload } from "./geometry"
import {
  baseColor,
  scalar,
  type ActiveDraw,
  type ResolvedParameters,
  type TextureInfo,
} from "./selection"

export type Mode = "textured" | "solid" | "wire"

const blockFormats: Record<number, [CompressedPixelFormat, number, number, string]> = {
  10: [RGBA_S3TC_DXT1_Format, 4, 8, "WEBGL_compressed_texture_s3tc"],
  12: [RGBA_S3TC_DXT5_Format, 4, 16, "WEBGL_compressed_texture_s3tc"],
  25: [RGBA_BPTC_Format, 4, 16, "EXT_texture_compression_bptc"],
  48: [RGBA_ASTC_4x4_Format, 4, 16, "WEBGL_compressed_texture_astc"],
  49: [RGBA_ASTC_5x5_Format, 5, 16, "WEBGL_compressed_texture_astc"],
  50: [RGBA_ASTC_6x6_Format, 6, 16, "WEBGL_compressed_texture_astc"],
}

export async function upload(
  renderer: WebGLRenderer,
  info: TextureInfo,
  index: number,
  read: ReadPayload,
) {
  const { width, height, format, srgb, payload } = info
  if (
    ![width, height].every(
      (v) => Number.isInteger(v) && v > 0 && v <= renderer.capabilities.maxTextureSize,
    )
  ) {
    throw new Error("贴图尺寸超出当前设备限制")
  }
  const gl = renderer.getContext()
  const pixelSpace = srgb ? SRGBColorSpace : NoColorSpace
  const block = blockFormats[format]
  const direct =
    block &&
    gl.getExtension(block[3]) &&
    (!srgb || (format !== 10 && format !== 12) || gl.getExtension("WEBGL_compressed_texture_s3tc_srgb"))
  let texture: Texture
  if (direct) {
    const raw = await read(payload)
    const [pixelFormat, side, bytes] = block
    const levels = []
    let offset = 0,
      w = width,
      h = height
    for (let i = 0; i < Math.min(16, info.mips || 1); i++) {
      const size = Math.ceil(w / side) * Math.ceil(h / side) * bytes
      if (offset + size > raw.byteLength) break
      // S3TC and BPTC only accept 4×4 aligned levels or the 2/1 tails.
      if (side === 4 && format < 48 && ((w > 2 && w % 4 !== 0) || (h > 2 && h % 4 !== 0))) break
      levels.push({ width: w, height: h, data: new Uint8Array(raw, offset, size) })
      offset += size
      if (w === 1 && h === 1) break
      w = Math.max(1, w >> 1)
      h = Math.max(1, h >> 1)
    }
    if (!levels.length) throw new Error("纹理基础层不完整")
    texture = new CompressedTexture(levels, width, height, pixelFormat)
    texture.minFilter = levels.length > 1 ? LinearMipmapLinearFilter : LinearFilter
  } else {
    const raw = await read(payload, index)
    if (raw.byteLength !== width * height * 4) throw new Error("贴图解码长度异常")
    texture = new DataTexture(new Uint8Array(raw), width, height)
    texture.generateMipmaps = true
    texture.minFilter = LinearMipmapLinearFilter
  }
  texture.magFilter = LinearFilter
  texture.colorSpace = pixelSpace
  texture.wrapS = texture.wrapT = RepeatWrapping
  texture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy())
  texture.needsUpdate = true
  return texture
}

export function surface(draw: ActiveDraw) {
  const material = new ShaderMaterial({
    side: DoubleSide,
    uniforms: {
      albedo: { value: null },
      useMap: { value: false },
      tint: { value: new Vector4(1, 1, 1, 1) },
      st: { value: new Vector4(...(draw.uv ?? [1, 1, 0, 0])) },
      clip: { value: -1 },
      gloss: { value: 0 },
      metal: { value: 0 },
      mode: { value: 0 },
    },
    vertexShader: `
      varying vec3 vNormal;
      varying vec3 vView;
      varying vec2 vUv;
      uniform vec4 st;
      void main(){
        vec4 p=modelViewMatrix*vec4(position,1.0);
        vNormal=normalMatrix*normal;
        vView=-p.xyz;
        vUv=uv*st.xy+st.zw;
        gl_Position=projectionMatrix*p;
      }`,
    fragmentShader: `
      uniform sampler2D albedo;
      uniform bool useMap;
      uniform vec4 tint;
      uniform float clip;
      uniform float gloss;
      uniform float metal;
      uniform int mode;
      varying vec3 vNormal;
      varying vec3 vView;
      varying vec2 vUv;
      void main(){
        vec4 texel=useMap?texture2D(albedo,vUv):vec4(1.0);
        if (mode==0 && texel.a<clip) discard;
        vec3 base=(mode==0 && useMap ? texel.rgb : vec3(.62,.63,.61));
        if (mode==0) base*=tint.rgb;
        vec3 view=normalize(vView);
        vec3 n=dot(vNormal,vNormal)>.0000001?normalize(vNormal):view;
        if (dot(n,view)<0.) n=-n;
        vec3 key=vec3(.3994,.7189,.5691);
        vec3 fill=vec3(-.7957,.3593,.4877);
        float sky=.5+.5*n.y;
        float rim=pow(1.-clamp(dot(n,view),0.,1.),3.);
        float spec=pow(max(0.,dot(n,normalize(view+key))),mix(12.,100.,gloss));
        vec3 color=base*(.25+.78*max(dot(n,key),0.)+.16*max(dot(n,fill),0.)+.11*sky*sky);
        color+=vec3(.10,.12,.16)*rim;
        if(mode==0)color+=mix(vec3(.32),base,metal)*gloss*spec;
        if(mode==2)color=mix(color,vec3(.96),.35);
        gl_FragColor=vec4(color, mode==0?tint.a:1.);
        #include <colorspace_fragment>
      }`,
  })
  return material
}

export function shade(
  material: ShaderMaterial,
  draw: ActiveDraw,
  params: ResolvedParameters,
  mode: Mode,
  map?: Texture,
) {
  const d = draw.source
  const color = baseColor(d, params)
  const clip =
    scalar(d, params, "_AlphaClip") ||
    scalar(d, params, "_EnableAlphaTest") ||
    d.material_overrides?.enable_keywords?.includes("_ALPHATEST_ON")
  const u = material.uniforms
  u.st.value.set(...(draw.uv ?? [1, 1, 0, 0]))
  u.albedo.value = map ?? null
  u.useMap.value = !!map && mode === "textured"
  u.mode.value = mode === "textured" ? 0 : mode === "solid" ? 1 : 2
  u.tint.value.set(...color)
  u.clip.value = clip ? (scalar(d, params, "_Cutoff") ?? 0.5) : -1
  u.gloss.value = Math.max(0, Math.min(1, scalar(d, params, "_Smoothness") ?? 0))
  u.metal.value = Math.max(0, Math.min(1, scalar(d, params, "_Metallic") ?? 0))
  // The second pass draws actual edges against this slightly recessed surface.
  material.polygonOffset = mode === "wire"
  material.polygonOffsetFactor = material.polygonOffsetUnits = 1
  const transparent = mode === "textured" && color[3] < 1
  if (material.transparent !== transparent) {
    material.transparent = transparent
    material.depthWrite = !transparent
    material.needsUpdate = true
  }
}
