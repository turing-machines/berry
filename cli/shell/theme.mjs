import {Box, Text as InkText, Spinner as InkSpinner, ThemeProvider, createTheme, h, useTheme} from './ink.mjs'

// Ink resolves colour depth at paint time. ink-ui owns capabilities, motion and NO_COLOR.
export function shellTheme(preset) {
  const base = createTheme({background: preset.mode === 'terminal' ? 'dark' : preset.mode})
  if (!base.policy.color) return {...base, preset, diff: base}
  const {ink, colors} = preset
  const theme = {...base, preset, colors: {...base.colors, ...colors, ...ink,
    canvas: preset.canvas, selection: preset.surface, onSelection: colors['surface.text'], selectionAccent: colors['surface.accent'],
    input: colors['surface.input'], muted: colors['ui.secondary'], rule: colors['ui.rule'],
    ...(base.colorLevel === 'ansi16' && {tool: 'blue', 'diffAdd.fg': base.colors.added, 'diffDel.fg': base.colors.removed}),
    onMenu: preset.menu.foreground, onSurfaceMuted: colors['surface.muted'], info: ink.link, dim: colors['ui.secondary'],
  }}
  return {...theme, diff: {...theme, colors: {...theme.colors, ...preset.diffInk}}}
}

// Retained transcript and document rows carry roles. Only mounted Ink components resolve them.
export function Text({tone = 'text', dimColor, children, ...props}) {
  const {colors} = useTheme()
  return h(InkText, {...props, color: colors[dimColor ? 'muted' : tone],
    dimColor: (dimColor || tone === 'muted') && !colors.muted}, children)
}

export function Surface({tone = 'selection', children, ...props}) {
  const fill = useTheme().colors[tone]
  return h(Box, {...props, backgroundColor: fill, borderBackgroundColor: fill}, children)
}

export function Spinner({label}) {
  const theme = useTheme()
  // Ink UI draws its spinner in accent and dims its built-in label.
  const spinnerTheme = {...theme, colors: {...theme.colors, accent: theme.colors.tool}}
  return h(Box, {gap: 1},
    h(ThemeProvider, {theme: spinnerTheme}, h(InkSpinner)),
    h(Text, {tone: 'tool'}, label))
}
