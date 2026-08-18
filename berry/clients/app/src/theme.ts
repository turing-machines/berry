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

export const usePalette = (): Palette => (useColorScheme() === "dark" ? dark : light)
