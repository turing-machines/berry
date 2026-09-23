import { shellOf } from "./shell.ts"

/** The kind of device this client records on: the owner's voice profile keeps each one's microphone apart. A phone's
 * React Native has no document; a browser does. */
export type VoiceDevice = "desktop" | "phone" | "web"
export const voiceDevice = (): VoiceDevice => shellOf() !== undefined ? "desktop" : (globalThis as { document?: unknown }).document === undefined ? "phone" : "web"
