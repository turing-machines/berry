import { Appearance, Platform, StyleSheet } from "react-native"
import { tokensOf, LIGHT, type ColorTokens } from "./palette.ts"

let palette = tokensOf(Appearance.getColorScheme() === "dark" ? "dark" : "light")
/** A projection of App's theme choice; styles read the same tokens on every platform. */
export function applyAppearance(theme: "system" | "light" | "dark", system: "light" | "dark"): void {
  palette = tokensOf(theme === "system" ? system : theme)
}
export const color = Object.defineProperties({}, Object.fromEntries(Object.keys(LIGHT).map(key => [key, { get: () => palette[key as keyof ColorTokens] }]))) as ColorTokens
export const THEME_CSS = ""
export const font = { mono: Platform.OS === "ios" ? "Menlo" : "monospace" }
export const layout = { contentMaxWidth: 760 } as const

export function themedStyles<T extends StyleSheet.NamedStyles<T>>(factory: () => T): T {
  let held: ColorTokens | undefined, styles: T
  return new Proxy({} as T, { get: (_target, key) => {
    if (held !== palette) { styles = StyleSheet.create(factory()); held = palette }
    return styles[key as keyof T]
  } })
}
