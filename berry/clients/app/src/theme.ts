import { Platform } from "react-native"

import { LIGHT, MONO_STACK, themeCss, varTokens, type ColorTokens } from "./palette.ts"

/**
 * THE DESIGN TOKENS (the legacy's, verbatim): one statement of the
 * client's palette, type and layout — every surface reads these names,
 * no module states a color of its own. Semantic names, not hex museums:
 * `accent` is the one action color, `ink*` the text ramp,
 * `surface/panel/ground/fill` the background ramp. The `overlay*`
 * family is the viewer's committed dark look — it does not follow the
 * theme. The palettes live in palette.ts; on web every token is a
 * var() reference and THEME_CSS resolves it by the system appearance —
 * components never learn which color scheme is up. Native keeps the light
 * literals.
 */
export const color: ColorTokens = Platform.OS === "web" ? varTokens() : LIGHT

/** The one root stylesheet the shell injects on web. */
export const THEME_CSS = Platform.OS === "web" ? themeCss() : ""

export const font = {
  mono: Platform.select({ ios: "Menlo", android: "monospace", default: MONO_STACK }),
} as const

export const layout = {
  /** The one reading-column width: feed, composer, notifications. */
  contentMaxWidth: 760,
} as const
