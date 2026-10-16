import type {ProseNode} from './markdown.ts'
import {frontmatter} from '../../../utils/markdown.ts'

/** Keep source bytes separately: gutters, previews and terminal escapes are presentation only. */
export const codeLines = (text: string): readonly string[] => (text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n'))
export const displayCode = (text: string): string => text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')

// Agents and skills are Markdown with YAML frontmatter. The frontmatter, with
// its delimiters, reads as YAML; the body in its own language, which is
// JavaScript for a code routine. The parts join back into the exact text.
export type CodePart = Readonly<{text: string; language: string; frontmatter: boolean}>
export function codeParts(text: string, language: string): readonly CodePart[] {
  const header = ['md', 'markdown'].includes(language.toLowerCase()) ? frontmatter(text) : undefined
  if (!header) return [{text, language, frontmatter: false}]
  const code = /^language:[ \t]*(['"]?)javascript\1[ \t]*$/m.test(header.yaml)
  return [{text: text.slice(0, text.length - header.body.length), language: 'yaml', frontmatter: true},
    {text: header.body, language: code ? 'javascript' : 'markdown', frontmatter: false}]
}

export type DiffLine = Readonly<{kind: 'context' | 'added' | 'removed'; text: string; old?: number; next?: number}>
const sourceLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? []

/** Bounded LCS after exact prefix/suffix removal. Large interiors remain an exact replacement. */
export function diffLines(before: string | null, after: string): readonly DiffLine[] {
  const a = sourceLines(before ?? ''), b = sourceLines(after), rows: DiffLine[] = []
  let start = 0, end = 0, old = 1, next = 1
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  const add = (kind: DiffLine['kind'], text: string) => rows.push({kind, text,
    ...(kind !== 'added' ? {old: old++} : {}), ...(kind !== 'removed' ? {next: next++} : {})})
  for (let i = 0; i < start; i++) add('context', a[i]!)
  const n = a.length - start - end, m = b.length - start - end
  if (n * m <= 250000 && n && m) {
    const width = m + 1, table = new Uint32Array((n + 1) * width)
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
      table[i * width + j] = a[start + i] === b[start + j] ? 1 + table[(i + 1) * width + j + 1]!
        : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!)
    let i = 0, j = 0
    while (i < n || j < m) {
      if (i < n && j < m && a[start + i] === b[start + j]) {add('context', a[start + i++]!); j++}
      else if (i < n && (j === m || table[(i + 1) * width + j]! >= table[i * width + j + 1]!)) add('removed', a[start + i++]!)
      else add('added', b[start + j++]!)
    }
  } else {
    for (let i = start; i < a.length - end; i++) add('removed', a[i]!)
    for (let i = start; i < b.length - end; i++) add('added', b[i]!)
  }
  for (let i = a.length - end; i < a.length; i++) add('context', a[i]!)
  return rows
}

export function diffPreview(rows: readonly DiffLine[]): readonly (DiffLine | number)[] {
  const visible = new Set<number>()
  rows.forEach((row, i) => {if (row.kind !== 'context') for (let at = Math.max(0, i - 3); at <= Math.min(rows.length - 1, i + 3); at++) visible.add(at)})
  const result: (DiffLine | number)[] = []
  let omitted = 0
  rows.forEach((row, i) => {
    if (visible.has(i)) {if (omitted) result.push(omitted); omitted = 0; result.push(row)} else omitted++
  })
  if (omitted) result.push(omitted)
  return result
}

/** Preview the parsed tree, never a sliced fence: code copy always receives its original source.
 * Code and diagram blocks bound their own height, so only narrative consumes the preview. */
export function prosePreview(tree: readonly ProseNode[]): {nodes: readonly ProseNode[]; folded: boolean} {
  let budget = 1000, lines = 14, folded = false
  const visit = (nodes: readonly ProseNode[]): ProseNode[] => {
    const result: ProseNode[] = []
    for (const node of nodes) {
      if (budget <= 0 || lines <= 0) {folded = true; break}
      if (node.type === 'fence' || node.type === 'code_block') result.push(node)
      else if (node.children.length) result.push({...node, children: visit(node.children)})
      else {
        const source = node.type === 'softbreak' || node.type === 'hardbreak' ? '\n' : node.content
        const chunks = source.split('\n'), allowed = chunks.slice(0, lines).join('\n').slice(0, budget)
        const truncated = allowed.length < source.length
        budget -= allowed.length; lines -= allowed.split('\n').length - 1
        result.push(truncated ? {...node, content: allowed + '…'} : node)
        if (truncated) {folded = true; budget = 0}
      }
      if (['paragraph', 'heading', 'list_item', 'tr'].includes(node.type)) lines--
    }
    return result
  }
  const nodes = visit(tree)
  return {nodes, folded}
}
