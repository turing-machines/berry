export type BerryShellApi = Readonly<{
  shell: string
  resetPresentation?: () => Promise<void>
  themePreference?: () => Promise<"system" | "light" | "dark">
  desktopPreferences?: (value?: Readonly<{ background: boolean }>) => Promise<Readonly<{ background: boolean }>>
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
