import type { WireNotice } from "../../../server/wire.ts"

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

export type BerryShellApi = Readonly<{
  shell: string
  /** Posts a notice as the system's own notification; tapping it brings the window back and reports the notice. */
  notify?: (notice: WireNotice) => Promise<void>
  onNoticeOpen?: (listener: (notice: WireNotice) => void) => () => void
  exportData?: () => Promise<Readonly<{ saved: boolean }>>
  resetPresentation?: () => Promise<void>
  themePreference?: () => Promise<"system" | "light" | "dark">
  desktopPreferences?: (value?: Readonly<{ background: boolean }>) => Promise<Readonly<{ background: boolean }>>
  updates?: (action?: UpdateAction, value?: boolean) => Promise<DesktopUpdateState>
  onUpdate?: (listener: (state: DesktopUpdateState) => void) => () => void
  onUpdatePreparation?: (listener: (action: "prepare" | "cancel") => Promise<{ ready: boolean; reason?: string }>) => () => void
  accountWorkspace?: () => Promise<{ handled: boolean; ok: boolean; error?: string }>
  accountSignOut?: () => Promise<{ handled: boolean; ok: boolean; error?: string }>
  devConnect?: () => Promise<{ ok: boolean; error?: string }>
  socialSignIn?: (provider: string) => Promise<{ ok: boolean; error?: string }>
  cancelSocialSignIn?: () => Promise<{ ok: boolean; error?: string }>
  openProfile?: () => Promise<Readonly<{ ok: boolean; error?: string }>>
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
