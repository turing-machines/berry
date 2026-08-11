/**
 * THE TWO PALETTES: the same semantic tokens, a light and a dark
 * value each — the glass follows the system appearance. Pure data and
 * one CSS builder, react-free, so the law witnesses without a
 * browser: dark overrides only keys light defines, and the COMMITTED
 * families never flip — the viewer's dark overlay, the media tile,
 * the scrims and the ink on accent look the same under either sky.
 */
export const LIGHT = {
  accent: "#1d6ef2",
  /** The accent as a SURFACE (the user bubble): stays deep and
   * saturated under both skies — the dark accent is lightened for
   * text and icons, and a bubble filled with it reads washed out. */
  accentGround: "#1d6ef2",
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
  shadow: "#000000",
  scrimStrong: "rgba(28,31,38,0.72)",
  scrimDanger: "rgba(179,56,46,0.82)",
  mediaGround: "#1c1f26",
  mediaInk: "#c8cdd6",
} as const

export type ColorTokens = { readonly [K in keyof typeof LIGHT]: string }

/** What flips under the dark sky. Committed families (overlay*,
 * media*, scrim*, shadow, onAccent, the bundle tints drawn on the dark
 * viewer) are deliberately absent — same look under either scheme. */
export const DARK: Readonly<Partial<ColorTokens>> = {
  accent: "#4c8dff",
  accentGround: "#1f5ed9",
  accentSoft: "#182b4d",
  accentDeep: "#a6c4ff",
  accentFill: "#1d3054",
  accentEdge: "#2e4a7d",

  ink: "#e7ebf2",
  inkSecondary: "#aab3c0",
  inkMuted: "#828b99",
  inkFaint: "#67707e",
  inkSection: "#76808f",

  surface: "#1b2029",
  panel: "#151920",
  ground: "#0e1116",
  fill: "#242b36",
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
}

const varName = (key: string): string => `--berry-${key}`

/** The web palette: every token a var() reference, resolved by the
 * one root stylesheet — components never learn which sky is up. */
export const varTokens = (): ColorTokens =>
  Object.fromEntries(Object.keys(LIGHT).map((key) => [key, `var(${varName(key)})`])) as ColorTokens

/** The one root stylesheet: light values on :root, the dark overrides
 * under the system's own media query, and the scrollbars drawn from
 * the same tokens — a themed surface never wears the browser's stock
 * chrome. Screens (iframes) are their own documents and keep their
 * own; the machine never restyles a page. */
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
