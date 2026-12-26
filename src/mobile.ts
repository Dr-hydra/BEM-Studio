import { invoke } from "@tauri-apps/api/core"

declare const __STUDIO_ANDROID__: boolean
export const android =
  (typeof __STUDIO_ANDROID__ !== "undefined" && __STUDIO_ANDROID__) ||
  (typeof navigator !== "undefined" && /\bAndroid\b/i.test(navigator.userAgent))

type Operation =
  | "status"
  | "pair"
  | "scene"
  | "sceneThumbnail"
  | "sceneOpen"
  | "sceneCopy"
  | "blenderBackend"
  | "addon"
  | "share"
  | "installBem"
  | "notices"
  | "notifications"
  | "background"
  | "workspace"

export function mobile<T = void>(action: Operation, params: Record<string, string> = {}, wid = "") {
  return invoke<T>("studio", { op: "mobile", wid, tid: "", arg: { action, ...params } })
}
