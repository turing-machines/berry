import { StyleSheet, Text, View } from 'react-native'
import Markdown from '@ronradtke/react-native-markdown-display'

import { C, mono } from './theme'

/**
 * The transcript's markdown: the machine speaks in bold, inline code and
 * tables, and a bubble must render them, not their syntax. One component,
 * themed to the palette, used wherever machine prose lands.
 *
 * Two departures from the library's defaults, both deliberate:
 * - its styles MERGE with ours per node, so every inherited dimension that
 *   can break line geometry (code_inline's padding and border) is zeroed
 *   explicitly — an inline chip must never outgrow its line;
 * - tables are rendered by our own rule: columns get width in proportion to
 *   their longest cell instead of the library's equal flex — space goes to
 *   the content that needs it.
 */
export function Md({ children }: { children: string }) {
  return (
    <Markdown style={styles} rules={rules}>
      {children}
    </Markdown>
  )
}

/** The plain text of an AST node, for measuring column weight. */
const textOf = (n: any): string =>
  String(n?.content ?? '') + (n?.children ?? []).map(textOf).join('')

/** The practical inline subset a table cell carries, rendered as spans. */
const spans = (n: any, key: string, style: object = {}): React.ReactNode => {
  if (n.type === 'text')
    return (
      <Text key={key} style={[t.cellText, style]}>
        {n.content}
      </Text>
    )
  if (n.type === 'code_inline')
    return (
      <Text key={key} style={[t.cellText, t.cellCode, style]}>
        {n.content}
      </Text>
    )
  const add =
    n.type === 'strong'
      ? { fontWeight: '700' as const }
      : n.type === 'em'
        ? { fontStyle: 'italic' as const }
        : n.type === 'link'
          ? { color: C.accent }
          : {}
  return (n.children ?? []).map((c: any, i: number) => spans(c, `${key}.${i}`, { ...style, ...add }))
}

const rules = {
  table: (node: any) => {
    const rows: Array<{ header: boolean; cells: any[] }> = []
    for (const section of node.children ?? [])
      for (const tr of section.children ?? [])
        rows.push({ header: section.type === 'thead', cells: tr.children ?? [] })
    const cols = Math.max(1, ...rows.map((r) => r.cells.length))
    // A column is as wide as its longest cell asks, proportionally: weight
    // by character count, floored so an empty column still has a body.
    const weight = Array.from({ length: cols }, (_, i) =>
      Math.max(3, ...rows.map((r) => textOf(r.cells[i]).length)),
    )
    // And never narrower than its longest single word: proportions must not
    // squeeze a column into breaking a word mid-character. Capped, so one
    // giant token (a URL) cannot blow the table out of the bubble.
    const floor = Array.from({ length: cols }, (_, i) => {
      const word = Math.max(
        2,
        ...rows.flatMap((r) => textOf(r.cells[i]).split(/\s+/).map((w) => w.length)),
      )
      return Math.min(word, 28) * 8 + 16
    })
    return (
      <View key={node.key} style={t.table}>
        {rows.map((r, ri) => (
          <View
            key={ri}
            style={[t.tr, r.header && t.thead, ri === rows.length - 1 && { borderBottomWidth: 0 }]}
          >
            {r.cells.map((c, ci) => (
              <View
                key={ci}
                style={[t.cell, { flexGrow: weight[ci]!, flexBasis: 0, minWidth: floor[ci]! }]}
              >
                <Text style={[t.cellText, r.header && t.th]}>
                  {(c.children ?? []).map((n: any, i: number) => spans(n, `${ci}.${i}`))}
                </Text>
              </View>
            ))}
          </View>
        ))}
      </View>
    )
  },
}

const t = StyleSheet.create({
  table: {
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 6,
    marginBottom: 6,
    overflow: 'hidden',
  },
  tr: { flexDirection: 'row', borderBottomWidth: 1, borderColor: C.border },
  thead: { backgroundColor: C.surface },
  cell: { paddingHorizontal: 8, paddingVertical: 5, minWidth: 24 },
  cellText: { color: C.text, fontSize: 13.5, lineHeight: 19 },
  cellCode: { fontFamily: mono, fontSize: 12.5, color: C.code },
  th: { fontWeight: '600' },
})

const block = {
  backgroundColor: C.surface,
  borderColor: C.border,
  borderWidth: 1,
  borderRadius: 8,
  padding: 10,
  fontFamily: mono,
  fontSize: 12.5,
  color: C.text,
}

const styles = {
  body: { color: C.text, fontSize: 15, lineHeight: 22 },
  paragraph: { marginTop: 0, marginBottom: 6 },
  heading1: { fontSize: 20, fontWeight: '700' as const, marginBottom: 6 },
  heading2: { fontSize: 18, fontWeight: '700' as const, marginBottom: 5 },
  heading3: { fontSize: 16, fontWeight: '600' as const, marginBottom: 4 },
  heading4: { fontSize: 15, fontWeight: '600' as const },
  strong: { fontWeight: '700' as const },
  link: { color: C.accent },
  // An inline chip must never outgrow its 22px line: every inherited
  // dimension is pinned, not just the ones we restyle.
  code_inline: {
    fontFamily: mono,
    fontSize: 13,
    lineHeight: 20,
    color: C.code,
    backgroundColor: C.surface,
    borderWidth: 0,
    borderRadius: 4,
    padding: 0,
    paddingHorizontal: 4,
    paddingVertical: 0,
  },
  code_block: block,
  fence: block,
  blockquote: {
    backgroundColor: C.surface,
    borderLeftColor: C.accent,
    borderLeftWidth: 3,
    paddingHorizontal: 10,
    paddingVertical: 2,
    marginBottom: 6,
  },
  bullet_list: { marginBottom: 6 },
  ordered_list: { marginBottom: 6 },
  bullet_list_icon: { color: C.dim },
  ordered_list_icon: { color: C.dim },
  hr: { backgroundColor: C.border, height: 1, marginVertical: 8 },
  image: { height: 240, borderRadius: 8 },
}
