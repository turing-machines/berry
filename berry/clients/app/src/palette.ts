/**
 * THE TWO PALETTES: the same semantic tokens, a light and a dark
 * value each — the glass follows the system appearance. Pure data and
 * one CSS builder, react-free, so the law witnesses without a
 * browser: dark overrides only keys light defines, and the COMMITTED
 * families never flip — the viewer's dark overlay, the media tile,
 * the scrims and the ink on accent look the same under either sky.
 */
/** The one WEB monospace stack — theme.ts derives its native
 * `font.mono` from it; a pure module (markdown's CSS) reads it
 * directly, because this file carries no react-native import. Three
 * spellings once lived across the glass. */
export const MONO_STACK = "ui-monospace, Menlo, monospace"

export const LIGHT = {
  accent: "#1d6ef2",
  /** The accent as a SURFACE (the user bubble) with its own ink:
   * under the light sky a deep saturated blue with white ink; under
   * the dark sky the family goes MONOCHROME (see DARK) and the bubble
   * is a raised neutral with the ink ramp's own light ink. */
  accentGround: "#1d6ef2",
  accentGroundInk: "#ffffff",
  accentSoft: "#e8f0fe",
  accentDeep: "#1d4fa8",
  accentFill: "#e7eefc",
  accentEdge: "#c9d9f7",

  ink: "#1c1f26",
  inkSecondary: "#5b6270",
  inkMuted: "#8a8f99",
  inkFaint: "#98a0ac",
  inkSection: "#7d8595",

  surface: "#ffffff",
  panel: "#f7f8fa",
  ground: "#f2f4f7",
  fill: "#eef1f5",
  /** Code backgrounds (inline and fenced): visibly apart from BOTH the
   * surface and the ground — flat prose now sits on the ground, where
   * `fill` all but vanished. */
  codeFill: "#e7eaef",
  border: "#e3e7ee",
  grip: "#c6ccd6",

  ok: "#1d7a4f",
  okDot: "#2fa36b",
  danger: "#c94f3f",
  dangerDeep: "#b3382e",
  warn: "#d9822b",
  amber: "#b07d1e",

  noticeText: "#a13a2c",
  noticeBg: "#fbeae7",
  noticeEdge: "#eed4cf",

  bundle: "#5b4fc7",
  bundleFill: "#eceafc",
  bundleBright: "#8f86e8",
  bundleSoft: "#c9c3f5",

  onAccent: "#ffffff",

  overlayBackdrop: "rgba(12,14,18,0.94)",
  overlayCard: "rgba(255,255,255,0.07)",
  overlayInk: "#ffffff",
  overlayText: "#e2e5ea",
  overlayMuted: "#98a0ac",
  overlaySection: "#7d8595",
  overlayFaint: "#6b7280",
  bundleGlow: "rgba(143,134,232,0.18)",
  scrim: "rgba(28,31,38,0.45)",
  /** The overlays' committed black lift (side overlay, call panel,
   * model menu) — the alpha rides IN the value, because consumers
   * write `boxShadow` strings (the shadow* props are deprecated on
   * the web, and `elevation` doubled the shadow there until it died)
   * and a var() reference cannot take an opacity of its own. */
  shadow: "rgba(0,0,0,0.2)",
  /** The FLOATING chrome's shadow (composer card, status chips): a
   * soft slate under the light sky — pure black read dirty at any
   * opacity — and true dark under the dark one. */
  shadowSoft: "rgba(169,177,191,0.33)",
  scrimStrong: "rgba(28,31,38,0.72)",
  scrimDanger: "rgba(179,56,46,0.82)",
  mediaGround: "#1c1f26",
  mediaInk: "#c8cdd6",
} as const

export type ColorTokens = { readonly [K in keyof typeof LIGHT]: string }

/** What flips under the dark sky. Committed families (overlay*,
 * media*, scrim*, shadow, the bundle tints drawn on the dark viewer)
 * are deliberately absent — same look under either scheme. `onAccent`
 * is NOT committed: the dark accent is near-white, and white ink on
 * it would vanish. */
export const DARK: Readonly<Partial<ColorTokens>> = {
  /** The dark accent family is MONOCHROME — a soft off-white, never a
   * hue and never bright white: a blue accent on the slate surfaces
   * rang false live under any saturation, so under the dark sky
   * "active" reads as LIT (brighter than the resting ink ramp), and
   * the user bubble becomes a raised neutral surface with the ink
   * ramp's own light ink. The light sky keeps its blue. */
  accent: "#d8dee8",
  /** The user bubble under the dark sky is a QUIET raised neutral —
   * the document (the assistant's flat prose) carries the feed's
   * weight, and a lit or hued bubble beside it pulled the eye to the
   * wrong side (both stood live: the blue rang false against the
   * slate, the off-white stole the focus). */
  accentGround: "#2a313d",
  accentGroundInk: "#e7ebf2",
  accentSoft: "#242a35",
  accentDeep: "#e2e7ef",
  accentFill: "#28303c",
  accentEdge: "#3e4757",

  ink: "#e7ebf2",
  inkSecondary: "#aab3c0",
  inkMuted: "#828b99",
  inkFaint: "#67707e",
  inkSection: "#76808f",

  surface: "#1b2029",
  panel: "#151920",
  ground: "#0e1116",
  fill: "#242b36",
  codeFill: "#1d232e",
  border: "#2d3542",
  grip: "#4b5563",

  ok: "#43c17d",
  okDot: "#34b46e",
  danger: "#e2604e",
  dangerDeep: "#f28b7d",
  warn: "#e09a49",
  amber: "#d3a94e",

  noticeText: "#ffa294",
  noticeBg: "#39201b",
  noticeEdge: "#57302a",

  bundle: "#9d94f0",
  bundleFill: "#272348",

  shadowSoft: "rgba(0,0,0,0.34)",

  /** Ink on the near-white dark accent — dark, or the label vanishes. */
  onAccent: "#171b22",
}

const varName = (key: string): string => `--berry-${key}`

/** §12.5: what a page may borrow — the glass's appearance as a small
 * page-facing vocabulary, resolved to literals per sky (a frame is its
 * own document; var() references cannot cross it). The names are the
 * contract the machine teaching states; a page opts in with
 * `var(--host-<name>, fallback)` and follows the sky it is shown
 * under. Names stay lowercase-kebab — the prelude's gate admits
 * nothing else. */
export const HOST_TOKENS: Readonly<{ [name: string]: keyof ColorTokens }> = {
  background: "surface",
  panel: "panel",
  ink: "ink",
  "ink-muted": "inkMuted",
  border: "border",
  accent: "accent",
  "on-accent": "onAccent",
  ok: "ok",
  warn: "warn",
  danger: "danger",
}

export const hostTokens = (theme: "light" | "dark"): Readonly<{ [name: string]: string }> => {
  const sky: ColorTokens = theme === "dark" ? { ...LIGHT, ...DARK } : LIGHT
  return Object.fromEntries(Object.entries(HOST_TOKENS).map(([name, key]) => [name, sky[key]]))
}

/** The web palette: every token a var() reference, resolved by the
 * one root stylesheet — components never learn which sky is up. */
export const varTokens = (): ColorTokens =>
  Object.fromEntries(Object.keys(LIGHT).map((key) => [key, `var(${varName(key)})`])) as ColorTokens

/** The one root stylesheet: light values on :root, the dark overrides
 * under the system's own media query, and the scrollbars drawn from
 * the same tokens — a themed surface never wears the browser's stock
 * chrome. Screens (iframes) are their own documents: the glass HANDS
 * its appearance in (hostTokens, sent by the frame in screen.tsx) and
 * a page opts in by referencing `--host-*` — nothing is restyled
 * unasked. */
export const themeCss = (): string => {
  const declarations = (tokens: Readonly<Partial<ColorTokens>>): string =>
    Object.entries(tokens)
      .map(([key, value]) => `${varName(key)}:${value}`)
      .join(";")
  const scrollbars = [
    `*{scrollbar-width:thin;scrollbar-color:var(--berry-grip) transparent}`,
    `*::-webkit-scrollbar{width:10px;height:10px}`,
    `*::-webkit-scrollbar-track{background:transparent}`,
    `*::-webkit-scrollbar-corner{background:transparent}`,
    `*::-webkit-scrollbar-thumb{background:var(--berry-grip);border-radius:8px;border:3px solid transparent;background-clip:padding-box}`,
    `*::-webkit-scrollbar-thumb:hover{background:var(--berry-inkFaint);border:3px solid transparent;background-clip:padding-box}`,
  ].join("\n")
  // Three states, the standard pattern: the system decides by media
  // query unless the shell pins `data-theme` on the root — a pinned
  // light wins under a dark system and a pinned dark under a light one.
  return [
    `:root{${declarations(LIGHT)}}`,
    `:root[data-theme="dark"]{${declarations(DARK)}}`,
    `@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){${declarations(DARK)}}}`,
    scrollbars,
  ].join("\n")
}
