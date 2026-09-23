import type { WireNotice } from "../../../server/wire.ts"
import type { MediaSessionMirror } from "./media-session-store.ts"

/** What the shell's floating bar asks of the session: the store's own operations, and the app brought back. */
export type MediaControlAction = "mute" | "unmute" | "stop" | "open"

export type DesktopUpdateState = Readonly<{
  revision: number
  phase: "unavailable" | "idle" | "checking" | "available" | "downloading" | "ready" | "waiting" | "installing" | "error"
  current: string
  automatic: boolean
  version?: string
  progress?: number
  message?: string
}>
export type UpdateAction = "check" | "download" | "install" | "cancel" | "automatic"

/** One account request through the shell: the shell's session carries the cookies, the page never leaves the app. */
export type ShellAccountRequest = Readonly<{ url: string; method: string; headers?: Readonly<Record<string, string>>; body?: string }>
export type ShellAccountResponse = Readonly<{ status: number; contentType: string; body: string; encoding: "utf8" | "base64" }>

/** What the desktop keeps outside the account: background running, updates, and which Cloud it pairs with. */
export type DesktopPreferences = Readonly<{ background: boolean; automaticUpdates: boolean; devCloud: boolean; devCloudOrigin: string }>

export type BerryShellApi = Readonly<{
  shell: string
  /** The shell hands Glass what the computer plays (its loopback) beside the microphone, for a recording. */
  systemAudio?: boolean
  accountRequest?: (request: ShellAccountRequest) => Promise<ShellAccountResponse>
  /** Posts a notice as the system's own notification; tapping it brings the window back and reports the notice. */
  notify?: (notice: WireNotice) => Promise<void>
  onNoticeOpen?: (listener: (notice: WireNotice) => void) => () => void
  /** Whether the person can see the page, the shell's word: a window hidden behind the tray keeps its page running. */
  attention?: () => Promise<boolean>
  onAttention?: (listener: (present: boolean) => void) => () => void
  /** The media session mirrored to the shell, which shows it as a floating bar while the window is out of sight; the
   * bar's controls come back the same road. The bar's own page reports its pill's size, the window's whole shape. */
  mediaSession?: (mirror: MediaSessionMirror | null) => void
  onMediaSession?: (listener: (mirror: MediaSessionMirror | null) => void) => () => void
  mediaControl?: (action: MediaControlAction) => void
  onMediaControl?: (listener: (action: MediaControlAction) => void) => () => void
  miniBarReady?: () => void
  miniBarSize?: (size: Readonly<{ width: number; height: number }>) => void
  exportData?: () => Promise<Readonly<{ saved: boolean }>>
  resetPresentation?: () => Promise<void>
  themePreference?: () => Promise<"system" | "light" | "dark">
  /** The installation's own settings; the reply also names the account server it pairs with. */
  desktopPreferences?: (value?: Partial<DesktopPreferences>) => Promise<DesktopPreferences & Readonly<{ cloud: string }>>
  updates?: (action?: UpdateAction, value?: boolean) => Promise<DesktopUpdateState>
  onUpdate?: (listener: (state: DesktopUpdateState) => void) => () => void
  onUpdatePreparation?: (listener: (action: "prepare" | "cancel") => Promise<{ ready: boolean; reason?: string }>) => () => void
  accountWorkspace?: () => Promise<{ handled: boolean; ok: boolean; error?: string }>
  accountSignOut?: () => Promise<{ handled: boolean; ok: boolean; error?: string }>
  socialSignIn?: (provider: string) => Promise<{ ok: boolean; error?: string }>
  cancelSocialSignIn?: () => Promise<{ ok: boolean; error?: string }>
  paneHost?: (guest: number, wire: string) => Promise<Readonly<{ ok: boolean; error?: string }>>
  paneRelease?: (wire: string) => Promise<void>
  theme?: (appearance: Readonly<{
    scheme: "light" | "dark"
    background: string
    ink: string
    mode: "system" | "light" | "dark"
    /** Scrollbar rules for browser guests, keyed by the scheme the shell pins: the palette is the single source. */
    guestCss: string
  }>) => void
}>

export const shellOf = (): BerryShellApi | undefined => {
  const held = (globalThis as { berryShell?: BerryShellApi }).berryShell
  return held?.shell === "berry-desktop" ? held : undefined
}

const decodeBase64 = (text: string): Uint8Array => {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at)
  return bytes
}

/** A fetch whose transport is the shell: the account client stays one code on every client. */
export const shellFetch = (shell: BerryShellApi): typeof fetch => async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  const headers: Record<string, string> = {}
  if (init?.headers) for (const [key, value] of new Headers(init.headers as ConstructorParameters<typeof Headers>[0])) headers[key] = value
  const result = await shell.accountRequest!({ url, method: init?.method ?? "GET", headers, ...(typeof init?.body === "string" ? { body: init.body } : {}) })
  const body = result.encoding === "base64" ? decodeBase64(result.body) : result.body
  return new Response(result.status === 204 ? null : body as ConstructorParameters<typeof Response>[0], { status: result.status, headers: { "content-type": result.contentType } })
}
