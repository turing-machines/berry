/**
 * The native window chrome: the OS title bar and menu are gone — the
 * glass's own header is the window's top — so the only native pixels
 * left are the caption buttons' overlay strip. Its colors are NOT the
 * shell's to know: the glass HANDS its resolved appearance over the
 * seam (§12.2's gesture at the shell scale, the same way frames get
 * `--host-*` tokens), computed from the ONE palette, and the shell
 * paints verbatim — the wall stands: clients/desktop reaches only
 * shell-api, never the design system. Until the first report the
 * shell wears its own two BOOT literals (the same standing as the
 * window's boot backgroundColor). Witnessed in
 * tests/laws/desktop-shell.test.ts.
 */

export type ChromeAppearance = Readonly<{ scheme: "light" | "dark"; background: string; ink: string }>

/** The glass header stands ~39 CSS px (10+18+10 padding+icon, 1px
 * rule); the caption strip matches so the buttons sit on the header. */
export const OVERLAY_HEIGHT = 38

/** The shell's boot guess before the glass reports — boot colors like
 * the window's backgroundColor, NOT a design system: the reported
 * appearance replaces them and is never derived here. */
export const BOOT_CHROME: Readonly<{ light: ChromeAppearance; dark: ChromeAppearance }> = {
  light: { scheme: "light", background: "#ffffff", ink: "#5b6270" },
  dark: { scheme: "dark", background: "#1b2029", ink: "#aab3c0" },
}

export const overlayColors = (appearance: ChromeAppearance): Readonly<{ color: string; symbolColor: string; height: number }> => ({
  color: appearance.background,
  symbolColor: appearance.ink,
  height: OVERLAY_HEIGHT,
})

/** The charitable ipc reader: a real sky and two plausible color
 * strings cross — junk has no representation. */
export const chromeAppearanceOf = (raw: unknown): ChromeAppearance | undefined => {
  if (typeof raw !== "object" || raw === null) return undefined
  const held = raw as { scheme?: unknown; background?: unknown; ink?: unknown }
  if (held.scheme !== "light" && held.scheme !== "dark") return undefined
  const color = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 64
  return color(held.background) && color(held.ink) ? { scheme: held.scheme, background: held.background, ink: held.ink } : undefined
}
