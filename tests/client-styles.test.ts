import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFileSync} from 'node:fs'
import {defaultStyle, resolveStyle, styleIds, styles, type Palette} from '../clients/app/src/ui/styles.ts'
import {mcpHostStyles} from '../clients/app/src/platform/mcp-styles.ts'

// WCAG 2.2 relative luminance and contrast ratio
// (https://www.w3.org/TR/WCAG22/#dfn-relative-luminance, #dfn-contrast-ratio).
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map(at => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
    .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (one: string, other: string) => {
  const [high, low] = [luminance(one), luminance(other)].sort((a, b) => b - a) as [number, number]
  return (high + 0.05) / (low + 0.05)
}

test('every style draws both color themes, and its text meets WCAG 2.2 AA contrast', () => {
  // Success Criterion 1.4.3: text at least 4.5:1 against what it is drawn on.
  const pairs: readonly (readonly [keyof Palette, keyof Palette])[] = [
    ...(['ink', 'secondary', 'muted'] as const).flatMap(text => (['surface', 'panel', 'ground'] as const).map(ground => [text, ground] as const)),
    ['onAccent', 'accent'], ['bubbleInInk', 'bubbleIn'], ['bubbleOutInk', 'bubbleOut'], ['noticeInk', 'notice'],
    ['danger', 'surface'], ['added', 'addedSoft'], ['removed', 'removedSoft'],
  ]
  for (const id of styleIds) for (const theme of ['light', 'dark'] as const) {
    const palette = styles[id].palettes[theme]
    for (const [text, ground] of pairs)
      assert.ok(contrast(palette[text], palette[ground]) >= 4.5, `${id} ${theme}: ${text} on ${ground} is ${contrast(palette[text], palette[ground]).toFixed(2)}:1`)
  }
})

test('a style scales the Berry design and rounds its corners by its own factors', () => {
  const berry = resolveStyle(defaultStyle, 'light', 'web'), minimalism = resolveStyle('minimalism', 'dark', 'web')
  assert.deepEqual([berry.scaled(13), berry.scaled(1.5), berry.radius(12)], [13, 1.5, 12], 'The default style is the Berry design itself')
  assert.equal(minimalism.radius(12), 6)
  assert.equal(minimalism.color, styles.minimalism.palettes.dark, 'The color theme picks a palette inside the style')
  assert.equal(minimalism.shadow(6, 20), undefined, 'A flat style casts no shadow')
  assert.match(berry.shadow(6, 20) ?? '', /^0 6px 20px rgba/)
  assert.deepEqual([berry.selection, minimalism.selection, berry.windowBar, minimalism.windowBar], ['fill', 'ink', 'gradient', 'floating'])
  assert.equal(resolveStyle('minimalism', 'light', 'native').font.sans, undefined, 'Native text keeps the platform interface font')
})

test('MCP Apps receive every standardized style variable, colors as light-dark() pairs', () => {
  const require = createRequire(new URL('../clients/app/package.json', import.meta.url))
  const schema = JSON.parse(readFileSync(require.resolve('@modelcontextprotocol/ext-apps/schema.json'), 'utf8')) as
    {$defs: {McpUiStyleVariableKey: {anyOf: readonly {const: string}[]}}}
  const keys = schema.$defs.McpUiStyleVariableKey.anyOf.map(entry => entry.const).sort()
  for (const id of styleIds) {
    const variables = mcpHostStyles(id)
    assert.deepEqual(Object.keys(variables).sort(), keys, `${id} sends exactly the standardized set`)
    assert.ok(Object.values(variables).every(value => typeof value === 'string' && value.length > 0))
    for (const key of keys.filter(key => key.startsWith('--color-'))) assert.match(variables[key as keyof typeof variables]!, /^light-dark\(.+, .+\)$/, key)
  }
  assert.equal(mcpHostStyles('minimalism')['--shadow-md'], 'none')
  assert.equal(mcpHostStyles('minimalism')['--border-radius-lg'], '6px')
})
