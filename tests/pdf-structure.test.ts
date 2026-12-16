import {test} from 'node:test'
import assert from 'node:assert/strict'
import {pdfOperation} from '../adapters/pdf/operation.ts'
import {pdfLayout, type PDFLayout} from '../adapters/pdf/layout.ts'
import {getDocument} from '../adapters/pdf/node_modules/pdfjs-dist/legacy/build/pdf.mjs'
import type {TextContent, StructTreeNode} from '../adapters/pdf/node_modules/pdfjs-dist/types/src/display/api.js'
import {pdfDocument as document, pdfText as at} from './fixtures/pdf.ts'
type ReadDocument = {pages: number; nextPage: number | null; selected: (PDFLayout & {number: number; textObjects?: unknown})[]}

test('PDF reading reconstructs shuffled numeric tables without changing literal values and continues bounded batches', async t => {
  const rows = [['Year', 'Revenue', 'Change'], ['2023', '1,234.50', '-12.5%'], ['2024', '', '(42)'], ['2025', '0', '17%']]
  const stream = rows.flatMap((row, r) => row.map((value, c) => at(value, 40 + c * 180, 740 - r * 20))).reverse().join('\n')
  const bytes = document([stream, ...Array.from({length: 8}, (_, i) => at('Page ' + (i + 2), 40, 740))])
  const read = await pdfOperation(bytes, {operation: 'read'}, t.signal)
  const result = read.document as unknown as ReadDocument
  assert.equal(result.pages, 9)
  assert.equal(result.nextPage, 9)
  assert.equal(result.selected.length, 8)
  assert.equal(result.selected[0]!.textObjects, undefined, 'Reading does not dump editing objects into model context')
  const table = result.selected[0]!.blocks.find(block => block.type === 'table')!
  assert.equal(table.type, 'table')
  if (table.type !== 'table') return assert.fail('Expected a table')
  assert.equal(table.basis, 'geometry')
  assert.equal(table.rows, 4)
  assert.equal(table.columns, 3)
  assert.deepEqual(table.cells.map(cell => cell.text), rows.flat())
  assert.deepEqual(table.cells.map(cell => [cell.row, cell.column]), rows.flatMap((row, r) => row.map((_, c) => [r, c])))
  assert.ok(result.selected[0]!.warnings.includes('inferred-table-structure'))
  assert.deepEqual(read.images?.map(image => image.page), [1], 'Inferred labels and amounts arrive with their original page for visual verification')
  const last = (await pdfOperation(bytes, {operation: 'read', pages: [9]}, t.signal)).document as unknown as ReadDocument
  assert.equal(last.nextPage, null)
  assert.deepEqual(last.selected.map(page => page.number), [9])
  await assert.rejects(pdfOperation(bytes, {operation: 'read', pages: [1, 2, 3, 4, 5, 6, 7, 8, 9]}, t.signal), /eight/)
})

test('two prose columns read down each column without becoming a table', async t => {
  const stream = [at('Left first', 40, 720), at('Right first', 350, 720), at('Left second', 40, 700),
    at('Right second', 350, 700), at('Left third', 40, 680), at('Right third', 350, 680)].reverse().join('\n')
  const read = (await pdfOperation(document([stream]), {operation: 'read'}, t.signal)).document as unknown as ReadDocument
  assert.deepEqual(read.selected[0]!.blocks.map(b => b.type === 'text' && b.text),
    ['Left first', 'Left second', 'Left third', 'Right first', 'Right second', 'Right third'])
})

test('pages without readable text supply bounded visual observations in the same read', async t => {
  const read = await pdfOperation(document(Array.from({length: 6}, () => '0.5 g 40 40 400 600 re f')), {operation: 'read'}, t.signal)
  const value = read.document as unknown as ReadDocument & {visualReview: {included: number[]; remaining: number[]}}
  assert.ok(value.selected.every(page => page.warnings.includes('no-extractable-text')))
  assert.deepEqual(value.visualReview, {included: [1, 2, 3, 4], remaining: [5, 6]})
  assert.deepEqual(read.images!.map(image => image.page), [1, 2, 3, 4])
  assert.ok(read.images!.every(image => Buffer.from(image.bytes).subarray(1, 4).toString() === 'PNG'))
})

test('tagged tables retain merged cells, header roles and empty cells without inventing zeroes', async t => {
  const content: TextContent = {lang: null, styles: {f: {fontFamily: 'sans-serif', ascent: 0.8, descent: -0.2, vertical: false}}, items: []}
  for (const [i, text] of ['Summary', 'Year', 'Amount', '2025'].entries()) {
    content.items.push({type: 'beginMarkedContentProps', id: 'm' + i},
      {str: text, dir: 'ltr', transform: [12, 0, 0, 12, 40 + i * 40, 700 - i * 20], width: text.length * 6, height: 12, fontName: 'f', hasEOL: false},
      {type: 'endMarkedContent', id: ''})
  }
  const cell = (role: string, id?: number, colSpan = 1): StructTreeNode => ({role, colSpan, children: id === undefined ? [] : [{type: 'content', id: 'm' + id}]})
  const tree: StructTreeNode = {role: 'Root', children: [{role: 'Table', children: [
    {role: 'TR', children: [cell('TH', 0, 2)]}, {role: 'TR', children: [cell('TH', 1), cell('TH', 2)]},
    {role: 'TR', children: [cell('TD', 3), cell('TD')]},
  ]}]}
  const loading = getDocument({data: document([''])})
  t.after(() => loading.destroy())
  const viewport = (await (await loading.promise).getPage(1)).getViewport({scale: 1})
  const result = pdfLayout(content, tree, viewport)
  assert.equal(result.readingOrder, 'tags')
  const table = result.blocks[0]!
  if (table.type !== 'table') return assert.fail('Expected native table structure')
  assert.equal(table.basis, 'tags')
  assert.equal(table.columns, 2)
  assert.equal(table.cells[0]!.columnSpan, 2)
  assert.equal(table.cells[0]!.header, true)
  assert.deepEqual(table.cells.at(-1), {row: 2, column: 1, rowSpan: 1, columnSpan: 1, text: '', bounds: null, header: false})

  // A tagged table can also carry content outside TR/TD, such as a caption.
  // That content must not disappear merely because the cells were recognized.
  const withCaption: StructTreeNode = {role: 'Root', children: [{role: 'Table', children: [
    {role: 'Caption', children: [{type: 'content', id: 'm0'}]},
    {role: 'TR', children: [cell('TH', 1), cell('TH', 2)]},
    {role: 'TR', children: [cell('TD', 3), cell('TD')]},
  ]}]}
  const partial = pdfLayout(content, withCaption, viewport)
  assert.ok(partial.warnings.includes('incomplete-structure-tags'))
  assert.match(JSON.stringify(partial.blocks), /Summary/)
  assert.match(JSON.stringify(partial.blocks), /2025/)

  content.items.length = 0
  for (const [row, values] of [['Label', 'Amount'], ['Item A', '10'], ['Item B', '20']].entries()) {
    for (const [column, str] of values.entries()) content.items.push(
      {type: 'beginMarkedContentProps', id: `m${row}-${column}`},
      {str, dir: 'ltr', transform: [12, 0, 0, 12, 40 + column * 180, 720 - row * 20],
        width: str.length * 6, height: 12, fontName: 'f', hasEOL: false},
      {type: 'endMarkedContent', id: ''})
  }
  const partiallyTagged = pdfLayout(content, {role: 'Root', children: [{role: 'P', children: [{type: 'content', id: 'm0-0'}]}]}, viewport)
  assert.deepEqual(partiallyTagged.blocks, pdfLayout(content, null, viewport).blocks)
  assert.ok(partiallyTagged.warnings.includes('incomplete-structure-tags'))
  assert.ok(partiallyTagged.warnings.includes('inferred-table-structure'),
    'An inferred table requires visual verification even when some content has structure tags')
})
