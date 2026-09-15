export const MONO_STACK = "ui-monospace, Menlo, monospace"

export const LIGHT = {
  accent: "#1d6ef2",
  accentGround: "#1d6ef2",
  accentGroundInk: "#ffffff",
  accentSoft: "#e8f0fe",
  ink: "#1c1f26",
  inkSecondary: "#5b6270",
  inkMuted: "#8a8f99",
  inkFaint: "#98a0ac",
  inkSection: "#7d8595",
  surface: "#ffffff",
  panel: "#f7f8fa",
  ground: "#f2f4f7",
  fill: "#eef1f5",
  codeFill: "#e7eaef",
  border: "#e3e7ee",
  grip: "#c6ccd6",
  okDot: "#2fa36b",
  danger: "#c94f3f",
  warn: "#d9822b",
  noticeText: "#a13a2c",
  noticeBg: "#fbeae7",
  noticeEdge: "#eed4cf",
  onAccent: "#ffffff",
  overlayBackdrop: "rgba(12,14,18,0.94)",
  overlayInk: "#ffffff",
  overlayMuted: "#98a0ac",
  scrim: "rgba(28,31,38,0.45)",
  shadow: "rgba(0,0,0,0.2)",
  shadowSoft: "rgba(169,177,191,0.33)",
  mediaGround: "#1c1f26",
  mediaInk: "#c8cdd6",
  bubbleIn: "#ffffff",
  bubbleInInk: "#1c1f26",
  bubbleOut: "#1d6ef2",
  bubbleOutInk: "#ffffff",
} as const

export type ColorTokens = { readonly [K in keyof typeof LIGHT]: string }

export const DARK: Readonly<Partial<ColorTokens>> = {
  accent: "#ef9bb5",
  accentGround: "#b82e4d",
  accentGroundInk: "#ffffff",
  accentSoft: "#44303a",
  ink: "#eee8ec",
  inkSecondary: "#b1a5ad",
  inkMuted: "#a0959d",
  inkFaint: "#82757e",
  inkSection: "#b1a5ad",
  surface: "#292428",
  panel: "#241f23",
  ground: "#1c191b",
  fill: "#302a2e",
  codeFill: "#302a2e",
  border: "#50464e",
  grip: "#766772",
  okDot: "#34b46e",
  danger: "#e2604e",
  warn: "#e09a49",
  noticeText: "#ffa294",
  noticeBg: "#39201b",
  noticeEdge: "#57302a",
  shadowSoft: "rgba(0,0,0,0.34)",
  onAccent: "#1c191b",
  mediaGround: "#1c191b",
  mediaInk: "#eee8ec",
  bubbleIn: "#2b272c",
  bubbleInInk: "#eee8ec",
  bubbleOut: "#2b5278",
  bubbleOutInk: "#ffffff",
}

export const tokensOf = (scheme: "light" | "dark"): ColorTokens => scheme === "dark" ? { ...LIGHT, ...DARK } : LIGHT

const variable = (key: string): string => `--berry-${key}`

export const varTokens = (): ColorTokens =>
  Object.fromEntries(Object.keys(LIGHT).map((key) => [key, `var(${variable(key)})`])) as ColorTokens

/** Scrollbar rules for a document Glass frames but does not style: a browser guest or a screen frame.
 * Only the WebKit pseudo-elements, so a page's own scrollbar styling still wins by cascade. */
export const framedScrollbarCss = (grip: string): string => [
  `::-webkit-scrollbar{width:10px;height:10px}`,
  `::-webkit-scrollbar-track{background:transparent}`,
  `::-webkit-scrollbar-thumb{background:${grip};border-radius:8px;border:3px solid transparent;background-clip:padding-box}`,
].join("")

/** A browser guest follows the shell's pinned color scheme, which is the theme chosen in Glass. */
export const guestScrollbarCss = (): string =>
  `@media (prefers-color-scheme: light){${framedScrollbarCss(LIGHT.grip)}}@media (prefers-color-scheme: dark){${framedScrollbarCss(tokensOf("dark").grip)}}`

/** Host tokens a screen frame receives: every palette color, kebab-cased, plus the frame's own background. */
export const hostTokens = (scheme: "light" | "dark"): Readonly<Record<string, string>> => {
  const palette = tokensOf(scheme)
  return { background: palette.surface, ...Object.fromEntries(Object.entries(palette).map(([key, value]) => [key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`), value])) }
}

export const themeCss = (): string => {
  const declarations = (tokens: Readonly<Partial<ColorTokens>>): string =>
    Object.entries(tokens).map(([key, value]) => `${variable(key)}:${value}`).join(";")
  return [
    `:root{color-scheme:light;${declarations(LIGHT)}}`,
    `:root[data-theme="dark"]{color-scheme:dark;${declarations(DARK)}}`,
    `@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){color-scheme:dark;${declarations(DARK)}}}`,
    `*{scrollbar-width:thin;scrollbar-color:var(--berry-grip) transparent}`,
    framedScrollbarCss("var(--berry-grip)"),
  ].join("\n")
}
