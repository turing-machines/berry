export type BerryShellApi = Readonly<{
  shell: string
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
