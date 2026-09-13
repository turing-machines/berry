import { Platform, StyleSheet } from "react-native"
import { LIGHT, MONO_STACK, themeCss, varTokens, type ColorTokens } from "./palette.ts"

export const color: ColorTokens = Platform.OS === "web" ? varTokens() : LIGHT
export const THEME_CSS = Platform.OS === "web" ? themeCss() : ""
export const font = { mono: Platform.select({ ios: "Menlo", android: "monospace", default: MONO_STACK }) } as const
export const layout = { contentMaxWidth: 760 } as const
export const themedStyles = <T extends StyleSheet.NamedStyles<T>>(factory: () => T): T => StyleSheet.create(factory())
