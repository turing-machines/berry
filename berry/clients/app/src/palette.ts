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
} as const

export type ColorTokens = { readonly [K in keyof typeof LIGHT]: string }

export const DARK: Readonly<Partial<ColorTokens>> = {
  accent: "#d8dee8",
  accentGround: "#2a313d",
  accentGroundInk: "#e7ebf2",
  accentSoft: "#242a35",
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
  okDot: "#34b46e",
  danger: "#e2604e",
  warn: "#e09a49",
  noticeText: "#ffa294",
  noticeBg: "#39201b",
  noticeEdge: "#57302a",
  shadowSoft: "rgba(0,0,0,0.34)",
  onAccent: "#171b22",
}

export const tokensOf = (scheme: "light" | "dark"): ColorTokens => scheme === "dark" ? { ...LIGHT, ...DARK } : LIGHT

const variable = (key: string): string => `--berry-${key}`

export const varTokens = (): ColorTokens =>
  Object.fromEntries(Object.keys(LIGHT).map((key) => [key, `var(${variable(key)})`])) as ColorTokens

export const themeCss = (): string => {
  const declarations = (tokens: Readonly<Partial<ColorTokens>>): string =>
    Object.entries(tokens).map(([key, value]) => `${variable(key)}:${value}`).join(";")
  return [
    `:root{${declarations(LIGHT)}}`,
    `:root[data-theme="dark"]{${declarations(DARK)}}`,
    `@media (prefers-color-scheme: dark){:root:not([data-theme="light"]){${declarations(DARK)}}}`,
    `*{scrollbar-width:thin;scrollbar-color:var(--berry-grip) transparent}`,
    `*::-webkit-scrollbar{width:10px;height:10px}`,
    `*::-webkit-scrollbar-track{background:transparent}`,
    `*::-webkit-scrollbar-thumb{background:var(--berry-grip);border-radius:8px;border:3px solid transparent;background-clip:padding-box}`,
  ].join("\n")
}
