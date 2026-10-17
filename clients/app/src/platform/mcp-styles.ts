import type {McpUiStyles} from '@modelcontextprotocol/ext-apps/app-bridge'
import {resolveStyle, type Palette, type StyleId} from '../ui/styles.ts'

type Role = (palette: Palette) => string
// The roles MCP Apps name, each drawn from one Berry palette role.
const colorRoles: Readonly<Record<'background' | 'text' | 'border' | 'ring', Readonly<Record<string, Role>>>> = {
  background: {primary: p => p.surface, secondary: p => p.panel, tertiary: p => p.ground, inverse: p => p.ink, ghost: p => p.fill,
    info: p => p.accentSoft, danger: p => p.notice, success: p => p.addedSoft, warning: p => p.notice, disabled: p => p.fill},
  text: {primary: p => p.ink, secondary: p => p.secondary, tertiary: p => p.muted, inverse: p => p.surface, ghost: p => p.muted,
    info: p => p.accent, danger: p => p.danger, success: p => p.added, warning: p => p.noticeInk, disabled: p => p.muted},
  border: {primary: p => p.border, secondary: p => p.border, tertiary: p => p.fill, inverse: p => p.ink, ghost: p => p.fill,
    info: p => p.accent, danger: p => p.danger, success: p => p.added, warning: p => p.noticeInk, disabled: p => p.border},
  ring: {primary: p => p.accent, secondary: p => p.secondary, inverse: p => p.surface, info: p => p.accent,
    danger: p => p.danger, success: p => p.added, warning: p => p.noticeInk},
}
// The Berry type scale as MCP Apps name it: interface, reading and heading sizes with their lines.
const typeScale = {text: {xs: [11, 16], sm: [12, 18], md: [15, 23], lg: [17, 25]},
  heading: {xs: [15, 21], sm: [17, 23], md: [20, 26], lg: [22, 28], xl: [24, 30], '2xl': [28, 34], '3xl': [34, 40]}} as const

// MCP Apps host styles: every standardized variable, since a partial set lets a
// view's own defaults clash with the host's. Colors are light-dark() pairs, as
// the specification asks, so a view follows the theme without another message.
export function mcpHostStyles(id: StyleId): McpUiStyles {
  const light = resolveStyle(id, 'light', 'web'), dark = resolveStyle(id, 'dark', 'web')
  const pair = (role: Role) => `light-dark(${role(light.color)}, ${role(dark.color)})`
  const px = (value: number) => `${light.scaled(value)}px`
  const shadow = (offset: number, blur: number) => light.shadow(offset, blur) === undefined ? 'none' : `0 ${px(offset)} ${px(blur)} ${pair(p => p.shadow)}`
  return Object.fromEntries([
    ...Object.entries(colorRoles).flatMap(([group, roles]) => Object.entries(roles).map(([role, value]) => [`--color-${group}-${role}`, pair(value)])),
    ['--font-sans', light.font.sans ?? 'system-ui'], ['--font-mono', light.font.mono ?? 'monospace'],
    ...Object.entries(light.font.weight).map(([weight, value]) => [`--font-weight-${weight}`, value]),
    ...Object.entries(typeScale).flatMap(([kind, sizes]) => Object.entries(sizes).flatMap(([size, [value, line]]) =>
      [[`--font-${kind}-${size}-size`, px(value)], [`--font-${kind}-${size}-line-height`, px(line)]])),
    ...([['xs', 4], ['sm', 6], ['md', 8], ['lg', 12], ['xl', 16]] as const).map(([size, value]) => [`--border-radius-${size}`, `${light.radius(value)}px`]),
    ['--border-radius-full', '9999px'], ['--border-width-regular', '1px'], ['--shadow-hairline', `0 0 0 1px ${pair(p => p.border)}`],
    ['--shadow-sm', shadow(1, 3)], ['--shadow-md', shadow(4, 12)], ['--shadow-lg', shadow(10, 30)],
  ]) as McpUiStyles
}
