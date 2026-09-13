export type BerryShellApi = Readonly<{
  shell: string
  themePreference?: () => Promise<"system" | "light" | "dark">
  localStatus?: () => Promise<{ configured: boolean; persistent: boolean; accountOrigin?: string; email?: string; cloud?: boolean; message?: string }>
  localConfigure?: (configuration: { provider: string; model: string; key: string; context: number; maxOutput: number }) => Promise<{ ok: boolean; error?: string }>
  localStart?: () => Promise<{ ok: boolean; error?: string }>
  localConnect?: (origin: string) => Promise<{ ok: boolean; error?: string }>
  localConnectCancel?: () => Promise<{ ok: boolean; error?: string }>
  localDisconnect?: () => Promise<{ ok: boolean; error?: string }>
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
  }>) => void
}>

export const shellOf = (): BerryShellApi | undefined => {
  const held = (globalThis as { berryShell?: BerryShellApi }).berryShell
  return held?.shell === "berry-desktop" ? held : undefined
}
