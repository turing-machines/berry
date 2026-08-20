import { useEffect } from "react"
import { useColorScheme } from "react-native"

/** The palette: two grounds, one accent, three tones. Chosen once, read
 * through tokens everywhere — no literal color leaves this file. */

export type Palette = Readonly<{
  bg: string
  panel: string
  border: string
  text: string
  dim: string
  accent: string
  accentText: string
  ok: string
  bad: string
  warn: string
}>

const light: Palette = {
  bg: "#f6f5f2",
  panel: "#ffffff",
  border: "#e3e1db",
  text: "#1d1c1a",
  dim: "#7a776f",
  accent: "#4a5d8f",
  accentText: "#ffffff",
  ok: "#3d7a4f",
  bad: "#a4453d",
  warn: "#a2762c",
}

const dark: Palette = {
  bg: "#161514",
  panel: "#211f1e",
  border: "#35322f",
  text: "#eceae6",
  dim: "#96938b",
  accent: "#8fa1cf",
  accentText: "#14131a",
  ok: "#7fb58e",
  bad: "#cf8a84",
  warn: "#c9a86a",
}

/** The user's theme word: forced light, forced dark, or the OS's own. */
export type ThemeChoice = "system" | "light" | "dark"

export const THEME_CHOICES: readonly ThemeChoice[] = ["system", "light", "dark"]

export const usePalette = (choice: ThemeChoice = "system"): Palette => {
  const system = useColorScheme()
  const mode = choice === "system" ? (system === "dark" ? "dark" : "light") : choice
  return mode === "dark" ? dark : light
}

/**
 * The one reading measure (the legacy's law): every column of content —
 * the chat's header, feed and composer — centers at this width. Full
 * bleed is for panes and media, not for lines of text with their labels
 * at the far edge of a wide screen.
 */
export const COLUMN = 760

/** The scrollbars wear the theme too (web only): the standard properties
 * reach every scroller at once — a default-white bar on the dark glass
 * was the one part of the page the palette could not touch. */
export const useThemedScrollbars = (palette: Palette): void => {
  useEffect(() => {
    const doc = (globalThis as { document?: Document }).document
    if (doc === undefined) return
    const id = "berry-scrollbars"
    const held = doc.getElementById(id)
    const style =
      held instanceof HTMLStyleElement
        ? held
        : (() => {
            const made = doc.createElement("style")
            made.id = id
            doc.head.appendChild(made)
            return made
          })()
    style.textContent = `* { scrollbar-width: thin; scrollbar-color: ${palette.border} transparent; }`
  }, [palette])
}
