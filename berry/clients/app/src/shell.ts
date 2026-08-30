/**
 * THE SHELL SEAM, read side: the desktop shell's preload exposes one
 * typed API surface (`berryShell`) and this is the ONE accessor every
 * component reads it through. A plain browser answers undefined and
 * every caller degrades to its web face.
 */
export type BerryShellApi = Readonly<{
  shell: string
  /** The resolved appearance paints the native chrome verbatim; `mode`
   * is the user's CHOICE ("system" pinned to nothing) — the shell hands
   * it to Chromium's nativeTheme.themeSource, which drives
   * prefers-color-scheme for every renderer, browser guests included.
   * Pinning a resolved scheme instead once deadlocked "system": the
   * glass's own matchMedia read the pin back, never the OS. */
  theme?: (appearance: Readonly<{ scheme: "light" | "dark"; background: string; ink: string; mode: "system" | "light" | "dark" }>) => void
  /** Bind the machine's pane HOST wire to a `<webview>` guest by its
   * webContents id — the shell attaches the guest's debugger and
   * bridges the driving protocol; the page never touches either. */
  paneHost?: (guestId: number, wireUrl: string) => Promise<Readonly<{ ok: boolean; error?: string }>>
}>

export const shellOf = (): BerryShellApi | undefined => {
  const held = (globalThis as { berryShell?: BerryShellApi }).berryShell
  return held !== undefined && held.shell === "berry-desktop" ? held : undefined
}
