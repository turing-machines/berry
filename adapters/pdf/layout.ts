import type {TextContent, StructTreeNode, StructTreeContent} from 'pdfjs-dist/types/src/display/api.js'
import type {PageViewport} from 'pdfjs-dist/legacy/build/pdf.mjs'

// Reading coordinates are points in the rendered page: left, top, right, bottom.
// Native editing indices and PDF coordinates remain owned by PDFPageObjects.
type Bounds = readonly [number, number, number, number]
type Span = {text: string; bounds: Bounds; size: number; direction: string; marks: readonly string[]}
export type PDFCell = Readonly<{row: number; column: number; rowSpan: number; columnSpan: number;
  text: string; bounds: Bounds | null; header?: boolean}>
export type PDFBlock = Readonly<{type: 'text'; text: string; bounds: Bounds; role?: string}>
  | Readonly<{type: 'table'; basis: 'tags' | 'geometry'; bounds: Bounds; rows: number; columns: number; cells: readonly PDFCell[]}>
export type PDFLayout = Readonly<{readingOrder: 'tags' | 'geometry'; blocks: readonly PDFBlock[]; warnings: readonly string[]}>
const rounded = (n: number) => Math.round(n * 100) / 100
const box = (items: readonly {bounds: Bounds}[]): Bounds => [
  Math.min(...items.map(i => i.bounds[0])), Math.min(...items.map(i => i.bounds[1])),
  Math.max(...items.map(i => i.bounds[2])), Math.max(...items.map(i => i.bounds[3])),
].map(rounded) as unknown as Bounds
const middle = (s: {bounds: Bounds}) => (s.bounds[1] + s.bounds[3]) / 2

function lines(spans: readonly Span[]): Span[][] {
  const rows: Span[][] = []
  for (const span of [...spans].sort((a, b) => middle(a) - middle(b) || a.bounds[0] - b.bounds[0])) {
    const row = rows.at(-1)
    if (row && Math.abs(middle(row[0]!) - middle(span)) <= Math.min(row[0]!.size, span.size) * 0.45) row.push(span)
    else rows.push([span])
  }
  return rows.map(row => row.sort((a, b) => a.bounds[0] - b.bounds[0]))
}

function lineText(spans: readonly Span[]): string {
  const rtl = spans.filter(s => s.direction === 'rtl').length > spans.length / 2
  const ordered = rtl ? [...spans].reverse() : spans
  return ordered.reduce((text, span, i) => {
    const before = ordered[i - 1]
    const gap = before ? rtl ? before.bounds[0] - span.bounds[2] : span.bounds[0] - before.bounds[2] : 0
    return text + (before && gap > Math.min(before.size, span.size) * 0.15 && !/\s$/u.test(text) && !/^\s/u.test(span.text) ? ' ' : '') + span.text
  }, '').trim()
}
const textOf = (spans: readonly Span[]) => lines(spans).map(lineText).join('\n')

function fragments(row: readonly Span[]): Span[][] {
  const result: Span[][] = []
  for (const span of row) {
    const previous = result.at(-1)?.at(-1)
    if (previous && span.bounds[0] - previous.bounds[2] < Math.max(12, Math.min(previous.size, span.size) * 1.2)) result.at(-1)!.push(span)
    else result.push([span])
  }
  return result
}

// Recursive whitespace cuts preserve columns. A full-width title/table first
// forces a horizontal cut; its neighbours can then be ordered independently.
function readingOrder(blocks: readonly PDFBlock[], depth = 0): PDFBlock[] {
  if (blocks.length < 2) return [...blocks]
  if (depth > 32) return [...blocks].sort((a, b) => a.bounds[1] - b.bounds[1] || a.bounds[0] - b.bounds[0])
  for (const axis of [0, 1] as const) {
    const sorted = [...blocks].sort((a, b) => a.bounds[axis] - b.bounds[axis])
    let edge = sorted[0]!.bounds[axis + 2]!, largest = axis === 0 ? 24 : 3, cut = 0
    for (let i = 1; i < sorted.length; i++) {
      const gap = sorted[i]!.bounds[axis] - edge
      if (gap > largest) {largest = gap; cut = i}
      edge = Math.max(edge, sorted[i]!.bounds[axis + 2]!)
    }
    if (cut) return [...readingOrder(sorted.slice(0, cut), depth + 1), ...readingOrder(sorted.slice(cut), depth + 1)]
  }
  return [...blocks].sort((a, b) => middle(a) - middle(b) || a.bounds[0] - b.bounds[0])
}

function geometric(spans: readonly Span[]): PDFBlock[] {
  const rows = lines(spans).map(row => fragments(row).map(group => ({text: lineText(group), bounds: box(group)})))
  const blocks: PDFBlock[] = []
  const numeric = (text: string) => /^[\s\d.,()%$€£¥+−–—\-]+$/u.test(text) && /\d/u.test(text)
  type Fragment = {text: string; bounds: Bounds}
  const align = (row: readonly Fragment[], columns: readonly Fragment[]) => {
    const result = new Map<number, Fragment>()
    let after = -1
    for (const cell of row) {
      const candidates = columns.flatMap((column, index) => {
        const distance = Math.min(Math.abs(cell.bounds[0] - column.bounds[0]), Math.abs(cell.bounds[2] - column.bounds[2]))
        return index > after && distance <= 8 ? [{index, distance}] : []
      }).sort((a, b) => a.distance - b.distance)
      if (!candidates.length) return undefined
      after = candidates[0]!.index
      result.set(after, cell)
    }
    return result
  }
  for (let start = 0; start < rows.length;) {
    const first = rows[start]!
    let columns = first
    let end = start + 1
    // Require repeated aligned numeric columns, not merely a page with columns.
    // Irregular or merged untagged cells stay as text instead of a false grid.
    if (first.length >= 2) while (end < rows.length) {
      const row = rows[end]!, previous = rows[end - 1]!
      const candidate = row.length > columns.length ? row : columns
      if (row.length < 2 || row[0]!.bounds[1] - previous[0]!.bounds[3] > 24
        || !align(row, candidate) || candidate !== columns && rows.slice(start, end).some(previous => !align(previous, candidate))) break
      columns = candidate
      end++
    }
    if (end - start >= 3 && rows.slice(start, end).filter(row => row.slice(1).some(cell => numeric(cell.text))).length >= 2) {
      const selected = rows.slice(start, end), cells: PDFCell[] = selected.flatMap((row, r) => {
        const matched = align(row, columns)!
        return columns.map((_, c) => ({row: r, column: c, rowSpan: 1, columnSpan: 1,
          ...matched.get(c) ?? {text: '', bounds: null}}))
      })
      blocks.push({type: 'table', basis: 'geometry', bounds: box(selected.flat()), rows: selected.length, columns: columns.length, cells})
      start = end
    } else {
      blocks.push(...first.map(cell => ({type: 'text' as const, ...cell})))
      start++
    }
  }
  return readingOrder(blocks)
}

export function pdfLayout(content: TextContent, tree: StructTreeNode | null, viewport: PageViewport): PDFLayout {
  const spans: Span[] = [], marks: string[] = [], warnings = new Set<string>()
  for (const item of content.items) {
    if (!('str' in item)) {
      if (item.type === 'endMarkedContent') marks.pop()
      else marks.push(item.id ?? '')
      continue
    }
    if (!item.str.trim()) continue
    const [a, b, c, d, x, y] = item.transform as number[]
    const size = Math.hypot(c!, d!) || item.height || 1
    const advance = Math.hypot(a!, b!) || 1
    const ascent = content.styles[item.fontName]?.ascent ?? 0.8
    const descent = content.styles[item.fontName]?.descent ?? -0.2
    const corners = [0, item.width].flatMap(w => [descent, ascent].map(h =>
      viewport.convertToViewportPoint(x! + a! / advance * w + c! * h, y! + b! / advance * w + d! * h)))
    const bounds: Bounds = [Math.min(...corners.map(p => p[0]!)), Math.min(...corners.map(p => p[1]!)),
      Math.max(...corners.map(p => p[0]!)), Math.max(...corners.map(p => p[1]!))].map(rounded) as unknown as Bounds
    if (![...bounds, size].every(Number.isFinite)) {warnings.add('invalid-text-geometry'); continue}
    const origin = viewport.convertToViewportPoint(x!, y!), baseline = viewport.convertToViewportPoint(x! + a!, y! + b!)
    if (item.dir === 'ttb' || Math.abs(baseline[1]! - origin[1]!) > Math.abs(baseline[0]! - origin[0]!)) warnings.add('rotated-or-vertical-text')
    if (/[\uFFFD\u0000-\u0008\uE000-\uF8FF]/u.test(item.str)) warnings.add('unreliable-text-encoding')
    spans.push({text: item.str, bounds, size, direction: item.dir, marks: [...marks]})
  }
  if (!spans.length) warnings.add('no-extractable-text')
  const used = new Set<Span>()
  const descendants = (node: StructTreeNode | StructTreeContent): Span[] => 'children' in node
    ? [...new Set(node.children.flatMap(descendants))] : node.type === 'content' ? spans.filter(s => s.marks.includes(node.id)) : []
  const blocks: PDFBlock[] = []
  const visit = (node: StructTreeNode | StructTreeContent) => {
    if (!('children' in node)) return
    const leaf = !node.children.some(child => 'children' in child)
    const values = node.role === 'Table' || leaf ? descendants(node) : []
    if (node.role === 'Table' && values.length) {
      const cells: PDFCell[] = [], occupied = new Set<string>()
      const assigned = new Set<Span>()
      let row = 0, columns = 0, rowCount = 0
      const collectRows = (part: StructTreeNode | StructTreeContent) => {
        if (!('children' in part)) return
        if (part.role !== 'TR') {part.children.forEach(collectRows); return}
        let column = 0
        for (const cell of part.children) {
          if (!('children' in cell) || !['TD', 'TH'].includes(cell.role)) continue
          const rowSpan = cell.rowSpan ?? 1, columnSpan = cell.colSpan ?? 1, text = descendants(cell)
          // Vendor attributes are untrusted document data, never allocation sizes.
          if (!Number.isSafeInteger(rowSpan) || !Number.isSafeInteger(columnSpan) || rowSpan < 1 || columnSpan < 1 || rowSpan * columnSpan > 10000)
            throw new Error('PDF table spans exceed the structural allowance')
          while (Array.from({length: columnSpan}, (_, c) => column + c).some(c => occupied.has(row + ':' + c))) column++
          for (let r = row; r < row + rowSpan; r++) for (let c = column; c < column + columnSpan; c++) occupied.add(r + ':' + c)
          for (const span of text) {
            if (assigned.has(span)) warnings.add('overlapping-structure-tags')
            assigned.add(span)
          }
          cells.push({row, column, rowSpan, columnSpan, text: textOf(text), bounds: text.length ? box(text) : null, header: cell.role === 'TH'})
          column += columnSpan
          columns = Math.max(columns, column)
          rowCount = Math.max(rowCount, row + rowSpan)
        }
        row++
      }
      collectRows(node)
      if (cells.length && cells.some(c => c.text)) {
        blocks.push({type: 'table', basis: 'tags', bounds: box(values), rows: rowCount, columns, cells})
        // A caption or note under Table is not necessarily in one of its cells.
        // Only consume spans actually returned, never the whole tagged subtree.
        assigned.forEach(s => used.add(s))
        return
      }
    }
    if (values.length && leaf) {
      const remaining = values.filter(s => !used.has(s))
      if (remaining.length) blocks.push({type: 'text', role: node.role, text: textOf(remaining), bounds: box(remaining)})
      remaining.forEach(s => used.add(s))
    } else node.children.forEach(visit)
  }
  if (tree) visit(tree)
  if (!tree || spans.some(s => !used.has(s)) || warnings.has('overlapping-structure-tags')) {
    if (tree) warnings.add('incomplete-structure-tags')
    // Partial tags cannot establish the order of untagged content relative to
    // the tagged portion. Retain every span and state the inferred order.
    const blocks = geometric(spans)
    if (blocks.some(b => b.type === 'table')) warnings.add('inferred-table-structure')
    return {readingOrder: 'geometry', blocks, warnings: [...warnings]}
  }
  return {readingOrder: 'tags', blocks, warnings: [...warnings]}
}
