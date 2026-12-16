function color(layer: number, rgb: number) {
  return `\x1b[${layer};2;${rgb >> 16};${rgb >> 8 & 255};${rgb & 255}m`
}

const hex = (rgb: number) => '#' + rgb.toString(16).padStart(6, '0')

function mix(base: number, accent: number, strength: number) {
  let rgb = 0
  for (const shift of [16, 8, 0]) {
    const a = base >> shift & 255, b = accent >> shift & 255
    rgb |= Math.round(a + (b - a) * strength) << shift
  }
  return hex(rgb)
}

type Ink = 'text' | 'muted' | 'accent' | 'link' | 'success' | 'error' | 'warning'

type PresentationColor = 'ui.secondary' | 'ui.rule' | 'surface.text' | 'surface.accent' | 'surface.muted' | 'menu.foreground' | 'menu.cursor' | 'menu.chosen'

function palette(name: string, mode: 'dark' | 'light' | 'terminal', canvas: number, surface: number, inks: Record<Ink, number>,
  presentation?: Record<PresentationColor, string>) {
  const mapInk = (paint: (rgb: number) => string) =>
    Object.fromEntries(Object.entries(inks).map(([role, rgb]) => [role, paint(rgb)])) as Record<Ink, string>
  const ink = mapInk(hex)
  const fg = mapInk(rgb => color(38, rgb))
  const bg = {canvas: color(48, canvas), surface: color(48, surface)}
  const light = mode === 'light'
  const tool = light ? '#385986' : '#7194c9'
  // Keep the theme's syntax hues on tinted rows. System starts with much
  // dimmer inks, especially for comments and line numbers.
  const diffInk = mapInk(rgb => mix(rgb, light ? 0 : 0xffffff, mode === 'terminal' ? 0.66 : 0.25))
  const colors = {canvas: hex(canvas), surface: hex(surface), tool,
    ...Object.fromEntries(Object.entries(ink).map(([key, value]) => ['ink.' + key, value])),
    // Keep the dominant channel distinct after Ink quantizes to 256 colors.
    'diffAdd.bg': mix(canvas, 0x10ac08, light ? 0.25 : 0.30),
    'diffDel.bg': mix(canvas, 0xff2c35, light ? 0.22 : 0.35),
    'diffAdd.fg': light ? '#106035' : '#74ec94',
    'diffDel.fg': light ? '#982534' : '#ff9b9b',
    'ui.secondary': ink.muted, 'ui.rule': ink.muted,
    'surface.input': mix(surface, 0, 0.2), 'surface.text': ink.text, 'surface.accent': ink.accent, 'surface.muted': ink.muted,
    'menu.foreground': hex(canvas), 'menu.cursor': ink.link, 'menu.chosen': ink.accent,
    ...presentation}
  const foreground = colors['menu.foreground']
  const fill = (background: string) => ({background,
    ansi: color(38, parseInt(foreground.slice(1), 16)) + color(48, parseInt(background.slice(1), 16))})
  const menu = {foreground, cursor: fill(colors['menu.cursor']), chosen: fill(colors['menu.chosen'])}
  return {name, mode, colors, canvas: colors.canvas, surface: colors.surface, tool, ink, diffInk, fg, bg, menu}
}

const graphiteSurface = 0x353940
const graphite = palette('Graphite', 'dark', 0x22252a, graphiteSurface, {
  text: 0xc7c8cb, muted: 0xa4a6ad, accent: 0xbaacd2, link: 0x98bbd0,
  success: 0xa3bcab, error: 0xdca3a1, warning: 0xd8b784,
})

export const terminalThemes = [
  graphite,
  palette('Harbor', 'dark', 0x192b35, 0x2b404a, {
    text: 0xbfcfd1, muted: 0xa3b2b7, accent: 0x8fc7c5, link: 0xa8bde2,
    success: 0xb0c79b, error: 0xe1aba6, warning: 0xd9c198,
  }),
  palette('Ember', 'dark', 0x302622, 0x443631, {
    text: 0xd1c4b5, muted: 0xb6a79b, accent: 0xd8af8e, link: 0x9dbecb,
    success: 0xb5c29a, error: 0xe0a5aa, warning: 0xd6c08b,
  }),
  palette('Paper', 'light', 0xe8e3d7, 0xd6cebd, {
    text: 0x403c36, muted: 0x5b554c, accent: 0x73503c, link: 0x365b72,
    success: 0x41603c, error: 0x854045, warning: 0x6b531d,
  }),
  palette('Mist', 'light', 0xdfe5ea, 0xcbd5dd, {
    text: 0x35434d, muted: 0x4f5b65, accent: 0x574f80, link: 0x385e78,
    success: 0x3b6053, error: 0x88444d, warning: 0x715523,
  }),
  palette('Sage', 'light', 0xdfe6da, 0xcbd6c5, {
    text: 0x354331, muted: 0x505c4b, accent: 0x3a6053, link: 0x415d76,
    success: 0x465f35, error: 0x86474b, warning: 0x6e5826,
  }),
  palette('System', 'terminal', 0x002b36, graphiteSurface, {
    text: 0x839496, muted: 0x073642, accent: 0xd33682, link: 0x2aa198,
    success: 0x859900, error: 0xdc322f, warning: 0xb58900,
  }, {
    'ui.secondary': '#425f66', 'ui.rule': '#839496',
    'surface.text': graphite.ink.text, 'surface.accent': graphite.ink.accent, 'surface.muted': graphite.ink.muted,
    'menu.foreground': graphite.menu.foreground, 'menu.cursor': graphite.menu.cursor.background, 'menu.chosen': graphite.menu.chosen.background,
  }),
].map(theme => {
  const fg = theme.fg
  return {...theme, markdown: {
    text: fg.text, muted: fg.muted, heading: fg.warning, link: fg.link, linkUrl: fg.muted,
    code: fg.accent, codeBlock: fg.success, codeBlockBorder: fg.muted, quote: fg.muted,
    quoteBorder: fg.muted, hr: fg.muted, listBullet: fg.accent,
  }}
})

export const systemTheme = terminalThemes.find(theme => theme.mode === 'terminal')!
