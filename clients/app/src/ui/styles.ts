// A style is the whole design of the client: a palette for each color theme
// it supports, its typefaces and weights, sizes, corners, shadows and the
// shapes its controls take. The color theme only picks a palette inside the
// style; it never changes the design. Names follow the canon: MCP Apps call
// light or dark the host's `theme`, shadcn calls a whole design a style, and
// `scaling` and `radius` are Radix Themes' factors over every size and corner.
// The desktop shell imports this module before any page exists, so it holds
// plain data only.

export type Theme = 'light' | 'dark'
export type ThemeMode = Theme | 'system'

export type Palette = Readonly<{
  accent: string; onAccent: string; accentSoft: string
  ink: string; secondary: string; muted: string
  surface: string; panel: string; ground: string; fill: string; border: string
  added: string; addedSoft: string; removed: string; removedSoft: string
  danger: string; notice: string; noticeInk: string; shadow: string
  bubbleIn: string; bubbleInInk: string; bubbleOut: string; bubbleOutInk: string
  codeComment: string; codeKeyword: string; codeString: string; codeNumber: string
}>

type Weight = '400' | '500' | '600' | '700'
// A web font stack and the family native platforms name; an absent native
// family is the platform's own interface font.
type Family = Readonly<{web: string; native?: string}>

export type Style = Readonly<{
  name: string
  description: string
  palettes: Readonly<Record<Theme, Palette>>
  font: Readonly<{sans: Family; mono: Family; weight: Readonly<{normal: Weight; medium: Weight; semibold: Weight; bold: Weight}>}>
  scaling: number
  radius: number
  shadows: boolean
  // A selected control shows on a filled background, or by its ink alone.
  selection: 'fill' | 'ink'
  // The window bar fades into the content under it, or has no band at all: its
  // controls float over content that reaches the window's top edge.
  windowBar: 'gradient' | 'floating'
}>

const systemSans = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif'
const mono: Family = {web: 'ui-monospace, SFMono-Regular, Consolas, monospace', native: 'monospace'}

const berry: Style = {
  name: 'Berry',
  description: 'Soft surfaces, rounded controls and a colored accent.',
  palettes: {
    light: {
      accent: '#1763d8', onAccent: '#ffffff', accentSoft: '#e8f0fe',
      ink: '#1c1f26', secondary: '#5b6270', muted: '#666d79',
      surface: '#ffffff', panel: '#f7f8fa', ground: '#f2f4f7', fill: '#eef1f5', border: '#e3e7ee',
      added: '#216b45', addedSoft: '#eaf5ed', removed: '#a13a2c', removedSoft: '#fbeae7',
      danger: '#b33e30', notice: '#fbeae7', noticeInk: '#a13a2c', shadow: 'rgba(169,177,191,0.33)',
      bubbleIn: '#ffffff', bubbleInInk: '#1c1f26', bubbleOut: '#1d6ef2', bubbleOutInk: '#ffffff',
      codeComment: '#606975', codeKeyword: '#8b246f', codeString: '#22622c', codeNumber: '#215ea2',
    },
    dark: {
      accent: '#ef9bb5', onAccent: '#1c191b', accentSoft: '#44303a',
      ink: '#eee8ec', secondary: '#b1a5ad', muted: '#a0959d',
      surface: '#292428', panel: '#241f23', ground: '#1c191b', fill: '#302a2e', border: '#50464e',
      added: '#8ad4a5', addedSoft: '#1d3529', removed: '#ffa294', removedSoft: '#39201b',
      danger: '#eb6d5b', notice: '#39201b', noticeInk: '#ffa294', shadow: 'rgba(0,0,0,0.34)',
      bubbleIn: '#2b272c', bubbleInInk: '#eee8ec', bubbleOut: '#2b5278', bubbleOutInk: '#ffffff',
      codeComment: '#a4aab6', codeKeyword: '#e8a5de', codeString: '#a9dbaa', codeNumber: '#aac9f6',
    },
  },
  font: {sans: {web: systemSans}, mono, weight: {normal: '400', medium: '500', semibold: '600', bold: '700'}},
  scaling: 1, radius: 1, shadows: true, selection: 'fill', windowBar: 'gradient',
}

// Neutral greys with an ink accent, flat surfaces, small corners and lighter
// type: a selected control is told apart by its stronger ink, never a fill,
// and the window has no header band, only its controls floating over content.
const minimalism: Style = {
  name: 'Minimalism',
  description: 'Neutral and flat: no header, fills, gradients or shadows.',
  palettes: {
    light: {
      accent: '#18181b', onAccent: '#fafafa', accentSoft: '#f4f4f5',
      ink: '#18181b', secondary: '#52525b', muted: '#71717a',
      surface: '#ffffff', panel: '#ffffff', ground: '#fafafa', fill: '#f4f4f5', border: '#e4e4e7',
      added: '#15803d', addedSoft: '#f0fdf4', removed: '#b91c1c', removedSoft: '#fef2f2',
      danger: '#dc2626', notice: '#fef2f2', noticeInk: '#b91c1c', shadow: 'rgba(24,24,27,0.08)',
      bubbleIn: '#ffffff', bubbleInInk: '#18181b', bubbleOut: '#f4f4f5', bubbleOutInk: '#18181b',
      codeComment: '#71717a', codeKeyword: '#a21caf', codeString: '#15803d', codeNumber: '#1d4ed8',
    },
    dark: {
      accent: '#fafafa', onAccent: '#18181b', accentSoft: '#27272a',
      ink: '#fafafa', secondary: '#a1a1aa', muted: '#8e8e96',
      surface: '#18181b', panel: '#18181b', ground: '#09090b', fill: '#27272a', border: '#2e2e33',
      added: '#4ade80', addedSoft: '#052e16', removed: '#f87171', removedSoft: '#2b0f0f',
      danger: '#f87171', notice: '#2b0f0f', noticeInk: '#fca5a5', shadow: 'rgba(0,0,0,0.5)',
      bubbleIn: '#18181b', bubbleInInk: '#fafafa', bubbleOut: '#27272a', bubbleOutInk: '#fafafa',
      codeComment: '#a1a1aa', codeKeyword: '#e879f9', codeString: '#86efac', codeNumber: '#93c5fd',
    },
  },
  font: {sans: {web: 'Inter, "Segoe UI Variable Text", system-ui, ' + systemSans}, mono,
    weight: {normal: '400', medium: '500', semibold: '500', bold: '600'}},
  scaling: 1, radius: 0.5, shadows: false, selection: 'ink', windowBar: 'floating',
}

export const styles = Object.freeze({berry, minimalism})
export type StyleId = keyof typeof styles
export const styleIds = Object.keys(styles) as StyleId[]
export const defaultStyle: StyleId = 'berry'
export const isStyleId = (value: unknown): value is StyleId => typeof value === 'string' && Object.hasOwn(styles, value)

// The reading measure is a line of prose, never the width of what it shows:
// diagrams, tables and code may take the whole conversation width.
const base = Object.freeze({contentWidth: 760, textMeasure: 560, textSize: 15, textLine: 23, codeSize: 13})

export type ResolvedStyle = Readonly<{
  id: StyleId; name: string; theme: Theme; color: Palette
  font: Readonly<{sans: string | undefined; mono: string | undefined; weight: Style['font']['weight']}>
  // A size of the Berry design, scaled by the style.
  scaled(value: number): number
  // A corner of the Berry design, rounded as the style rounds.
  radius(value: number): number
  // A drop shadow, or none in a flat style.
  shadow(offset: number, blur: number): string | undefined
  selection: Style['selection']; windowBar: Style['windowBar']
  // The style's factors, for documents that apply them as CSS.
  factors: Readonly<{scaling: number; radius: number}>
  measure: Readonly<{contentWidth: number; textMeasure: number; textSize: number; textLine: number; codeSize: number}>
}>

export function resolveStyle(id: StyleId, theme: Theme, platform: 'web' | 'native'): ResolvedStyle {
  const style = styles[id], color = style.palettes[theme]
  const family = (value: Family) => platform === 'web' ? value.web : value.native
  const scaled = (value: number) => style.scaling === 1 ? value : Math.round(value * style.scaling * 2) / 2
  return {id, name: style.name, theme, color,
    font: {sans: family(style.font.sans), mono: family(style.font.mono), weight: style.font.weight},
    scaled, radius: value => style.radius === 1 && style.scaling === 1 ? value : Math.round(value * style.radius * style.scaling),
    shadow: (offset, blur) => style.shadows ? `0 ${scaled(offset)}px ${scaled(blur)}px ${color.shadow}` : undefined,
    selection: style.selection, windowBar: style.windowBar, factors: {scaling: style.scaling, radius: style.radius},
    measure: {contentWidth: scaled(base.contentWidth), textMeasure: scaled(base.textMeasure), textSize: scaled(base.textSize),
      textLine: scaled(base.textLine), codeSize: scaled(base.codeSize)}}
}
