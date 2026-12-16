import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {readFile as readBytes, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {pdfBindings} from '../adapters/pdf/bindings.ts'
import {documentSession} from './fixtures/document-session.ts'
import {pdfOperation} from '../adapters/pdf/operation.ts'
import type {PDFBlock} from '../adapters/pdf/layout.ts'
import {encodeImage, decodeImagePixels} from '../adapters/images/image.ts'
import type {Reference} from '../runtime/memory/reference.ts'
import type {Value} from '../runtime/memory/value.ts'

type Inspection = {pages: number; selected: {number: number; blocks: PDFBlock[]; width: number; height: number;
  imageObjects: {index: number; width: number; height: number; matrix: number[]; bounds: number[]}[];
  textObjects: {index: number; text: string; bounds: number[];
    appearance: {font: string; size: number; matrix: number[]; color: number[] | null; mode: number}}[]}[];
  fields: {id: string; fieldName: string; fieldValue: string | string[]; readOnly: boolean; pageIndex: number; buttonValue?: string}[]}
const pageText = (page: Inspection['selected'][number]) => page.blocks.map(block => block.type === 'text'
  ? block.text : block.cells.map(cell => cell.text).join('\t')).join('\n')
async function fixture(t: TestContext) {
  const docs = await documentSession(t, pdfBindings())
  return {directory: docs.directory, request: docs.request, inspect: docs.invoke, bytes: docs.bytes, entry: docs.entry,
    get retained() {return docs.retained}, store: (bytes: Uint8Array, filename = 'source.pdf', mediaType = 'application/pdf') => docs.offer(bytes, filename, mediaType),
    async invoke(name: string, file: Reference, args: Record<string, Value> = {}) {
      const value = await docs.invoke('pdf.' + name, {file, ...(name === 'read' && {objects: true}), ...args})
      const result = name === 'read' ? (value as {parts: {data?: Value}[]}).parts.find(part => part.data)?.data : value
      assert.ok(result, 'Missing structured PDF content')
      return result as {document: Inspection; file: Reference; bytes: number; sha256: string}
    }}
}

test('PDF form edits round-trip through vendor serialization and versioned Files publication', async t => {
  const owner = await fixture(t), original = await readBytes(new URL('./fixtures/documents/form.pdf', import.meta.url))
  const source = await owner.store(original), initial = (await owner.invoke('read', source)).document
  const field = initial.fields.find(field => field.fieldName === 'Name')!
  assert.equal(field.fieldValue, 'Before')
  const edited = await owner.invoke('edit', source, {filename: 'edited.pdf', fields: [{id: field.id, value: 'Berry edited this field'}]})
  const after = (await owner.invoke('read', edited.file)).document
  assert.equal(after.fields.find(field => field.fieldName === 'Name')!.fieldValue, 'Berry edited this field')
  for (const other of initial.fields.filter(field => field.fieldName !== 'Name'))
    assert.deepEqual(after.fields.find(field => field.id === other.id), other)
  assert.deepEqual(await owner.bytes(source), original)
  const combined = await owner.invoke('edit', source, {filename: 'combined.pdf', pages: [1],
    fields: [{id: field.id, value: 'Saved before page selection'}]})
  const combinedFields = (await owner.invoke('read', combined.file)).document.fields
  assert.equal(combinedFields.find(field => field.fieldName === 'Name')!.fieldValue, 'Saved before page selection')
  const root = owner.directory
  await writeFile(join(root, 'form.pdf'), original)
  const version = (await owner.inspect('files.read', {file: source, length: 0}) as {sha256: string}).sha256
  const publish = () => owner.request('files.export', {path: 'form.pdf', file: edited.file, version})
  assert.deepEqual(await readBytes(join(root, 'form.pdf')), original)
  assert.equal((await publish()).status, 'completed')
  assert.deepEqual(await readBytes(join(root, 'form.pdf')), await owner.bytes(edited.file))
  assert.match(String((await publish()).value), /version conflict/i)
})

test('PDF signature insertion, date text, uniform enlargement and rendered transparency share the retained pipeline', async t => {
  const owner = await fixture(t), original = await readBytes(new URL('./fixtures/documents/text-form.pdf', import.meta.url))
  const source = await owner.store(original), before = (await owner.invoke('read', source)).document
  const png = await encodeImage(await readBytes(new URL('./fixtures/documents/signature.svg', import.meta.url)), {format: 'png'})
  const signature = await owner.store(png.bytes, 'signature.png', 'image/png')
  const field = before.fields.find(field => field.fieldName === 'Name')!
  const edited = await owner.invoke('edit', source, {filename: 'signed.pdf', pages: [1, 1],
    fields: [{id: field.id, value: 'Alex Morgan'}],
    text: [{page: 1, value: '10-26-2026', style: {font: 'Helvetica', size: 12, matrix: [1, 0, 0, 1, 280, 500], color: [0, 0, 0]}}],
    images: [{page: 1, file: signature, x: 72, y: 500, width: 120}]})
  const inserted = (await owner.invoke('read', edited.file, {pages: [1, 2]})).document
  assert.equal(inserted.pages, 2)
  const second = (await owner.invoke('read', edited.file, {pages: [2]})).document
  assert.ok(second.fields.length > 0)
  assert.ok(second.fields.every(field => field.pageIndex === 1), 'A page batch carries only its own widgets')
  assert.match(pageText(inserted.selected[0]!), /10-26-2026/)
  assert.deepEqual(inserted.selected[0]!.textObjects.slice(0, before.selected[0]!.textObjects.length), before.selected[0]!.textObjects)
  assert.deepEqual(inserted.selected[0]!.imageObjects, inserted.selected[1]!.imageObjects)
  const image = inserted.selected[0]!.imageObjects[0]!
  assert.deepEqual(image.matrix, [120, 0, 0, 60, 72, 500])
  assert.equal(image.width, 120); assert.equal(image.height, 60)
  assert.ok(inserted.fields.every(field => field.fieldName !== 'Name' || field.fieldValue === 'Alex Morgan'))
  const enlarged = await owner.invoke('edit', edited.file, {filename: 'enlarged.pdf', images: [{page: 1, index: image.index, before: image.matrix, scale: 1.5}]})
  const after = (await owner.invoke('read', enlarged.file, {pages: [1, 2]})).document
  assert.equal(after.selected[0]!.imageObjects.length, 1, 'Enlargement changes the original image, not another overlay')
  assert.deepEqual(after.selected[0]!.imageObjects[0]!.matrix, [180, 0, 0, 90, 72, 500])
  assert.deepEqual(after.selected[0]!.textObjects, inserted.selected[0]!.textObjects)
  assert.deepEqual(after.selected[1], inserted.selected[1])
  assert.deepEqual(await owner.bytes(source), original)
  const rendered = await owner.inspect('pdf.render', {file: enlarged.file, pages: [1], maxEdge: 4096})
  const part = await owner.inspect('project', rendered) as {mediaType: string; raw: string}
  assert.equal(part.mediaType, 'image/png')
  const pixels = await decodeImagePixels(Buffer.from(part.raw, 'base64'), 8 * 1024 * 1024)
  assert.ok(pixels.height > 1584 && pixels.height <= 4096)
  assert.ok(pixels.width * pixels.height <= 8 * 1024 * 1024, 'The largest accepted edge fits the pixel budget without a failed retry')
  const scale = pixels.height / after.selected[0]!.height
  const left = Math.round(72 * scale), top = Math.round((after.selected[0]!.height - 590) * scale)
  const pixel = (x: number, y: number) => [...pixels.bytes.subarray((y * pixels.width + x) * 4, (y * pixels.width + x) * 4 + 4)]
  assert.deepEqual(pixel(left, top), [255, 255, 255, 255], 'Transparent signature margins preserve the white page')
  let blue = 0
  for (let y = top; y < top + 90 * scale; y++) for (let x = left; x < left + 180 * scale; x++) {
    const [r, g, b] = pixel(x, y)
    if (b! > 80 && b! > r! * 2 && b! > g! * 1.5) blue++
  }
  assert.ok(blue > 500, 'The saved PDF renders the supplied signature in its requested bounds')
  const retained = owner.retained
  for (const change of [{page: 1, index: image.index, before: image.matrix, scale: 2},
    {page: 1, index: image.index, before: after.selected[0]!.imageObjects[0]!.matrix, scale: 0}]) {
    const refused = await owner.request('pdf.edit', {file: enlarged.file, filename: 'refused.pdf', images: [change]})
    assert.equal(refused.status, 'failed')
    assert.equal(owner.retained, retained)
  }
})

test('PDF page selection preserves requested order and text after reopening', async t => {
  const owner = await fixture(t), original = await readBytes(new URL('./fixtures/documents/pages.pdf', import.meta.url))
  const source = await owner.store(original), before = (await owner.invoke('read', source, {pages: [1, 2]})).document
  const edited = await owner.invoke('edit', source, {filename: 'reordered.pdf', pages: [2, 1]})
  const after = (await owner.invoke('read', edited.file, {pages: [1, 2]})).document
  assert.equal(after.pages, 2)
  assert.deepEqual(after.selected.map(pageText), [...before.selected].reverse().map(pageText))
  const extracted = await owner.invoke('edit', source, {filename: 'page-two.pdf', pages: [2]})
  const single = (await owner.invoke('read', extracted.file)).document
  assert.equal(single.pages, 1)
  assert.equal(pageText(single.selected[0]!), pageText(before.selected[1]!))
  const duplicated = await owner.invoke('edit', source, {filename: 'copies.pdf', pages: [2, 1, 2]})
  const copies = (await owner.invoke('read', duplicated.file, {pages: [1, 2, 3]})).document
  assert.equal(copies.pages, 3)
  assert.deepEqual(copies.selected.map(pageText), [pageText(before.selected[1]!), pageText(before.selected[0]!), pageText(before.selected[1]!)])
  assert.deepEqual(await owner.bytes(source), original)
})

test('PDF page text edits replace the native object and survive reordered repeated pages', async t => {
  const owner = await fixture(t), original = await readBytes(new URL('./fixtures/documents/pages.pdf', import.meta.url))
  const source = await owner.store(original), before = (await owner.invoke('read', source, {pages: [1, 2]})).document
  const target = before.selected[0]!.textObjects.find(object => object.text === 'Berry PDF')!
  assert.ok(target)
  const text = [{page: 1, index: target.index, before: target.text, value: 'preview'}]
  const edited = await owner.invoke('edit', source, {filename: 'text-edited.pdf', text})
  const after = (await owner.invoke('read', edited.file, {pages: [1, 2]})).document
  const editedObjects = after.selected[0]!.textObjects
  assert.equal(editedObjects.find(object => object.index === target.index)!.text, 'preview')
  assert.doesNotMatch(pageText(after.selected[0]!), /Berry PDF/)
  assert.match(pageText(after.selected[0]!), /preview/)
  assert.equal(editedObjects.length, before.selected[0]!.textObjects.length, 'An edit must not add an overlay object')
  assert.deepEqual(editedObjects.filter(object => object.index !== target.index), before.selected[0]!.textObjects.filter(object => object.index !== target.index))
  assert.deepEqual(after.selected[1], before.selected[1])
  const reordered = await owner.invoke('edit', source, {filename: 'text-reordered.pdf', text, pages: [2, 1, 1]})
  const selected = (await owner.invoke('read', reordered.file, {pages: [1, 2, 3]})).document.selected
  assert.equal(pageText(selected[0]!), pageText(before.selected[1]!))
  assert.deepEqual(selected[1]!.textObjects, editedObjects)
  assert.deepEqual(selected[2]!.textObjects, editedObjects)
  assert.deepEqual(await owner.bytes(source), original)
})

test('PDF refuses stale text objects and unavailable glyphs without retaining a partial result', async t => {
  const owner = await fixture(t), source = await owner.store(await readBytes(new URL('./fixtures/documents/pages.pdf', import.meta.url)))
  const before = (await owner.invoke('read', source)).document
  const target = before.selected[0]!.textObjects.find(object => object.text === 'Berry PDF')!
  const valid = {page: 1, index: target.index, before: target.text, value: 'preview'}
  const count = owner.retained
  for (const text of [[{...valid, before: 'Stale text'}], [{...valid, index: 9999}], [{...valid, page: 3}],
    [{...valid, value: 'Updated'}], [{...valid, value: 'Two\nlines'}], [valid, valid]]) {
    const result = await owner.request('pdf.edit', {file: source, filename: 'refused.pdf', text})
    assert.equal(result.status, 'failed', JSON.stringify({text, result}))
    assert.equal(owner.retained, count)
  }
})

test('PDF explicitly replaces a subset-font object with declared standard-font styling', async t => {
  const owner = await fixture(t), original = await readBytes(new URL('./fixtures/documents/pages.pdf', import.meta.url))
  const source = await owner.store(original), before = (await owner.invoke('read', source, {pages: [1, 2]})).document
  const target = before.selected[0]!.textObjects.find(object => object.text === 'Berry PDF')!
  const style = {font: 'Helvetica-Bold', size: 16, matrix: [1, 0, 0, 1, 72, 740], color: [25, 60, 160]}
  const text = [{page: 1, index: target.index, before: target.text, value: 'Updated', style}]
  const edited = await owner.invoke('edit', source, {filename: 'styled.pdf', text})
  const after = (await owner.invoke('read', edited.file, {pages: [1, 2]})).document
  const objects = after.selected[0]!.textObjects
  assert.equal(objects.length, before.selected[0]!.textObjects.length, 'A font change must replace the original, not overlay it')
  assert.deepEqual(objects.find(object => object.index === target.index)!.appearance,
    {font: style.font, size: style.size, matrix: style.matrix, color: [...style.color, 255], mode: 0})
  assert.match(pageText(after.selected[0]!), /Updated/)
  assert.doesNotMatch(pageText(after.selected[0]!), /Berry PDF/)
  assert.deepEqual(objects.filter(object => object.index !== target.index), before.selected[0]!.textObjects.filter(object => object.index !== target.index))
  assert.deepEqual(after.selected[1], before.selected[1])
  const reordered = await owner.invoke('edit', source, {filename: 'styled-reordered.pdf', text, pages: [2, 1, 1]})
  const selected = (await owner.invoke('read', reordered.file, {pages: [1, 2, 3]})).document.selected
  assert.deepEqual(selected[1]!.textObjects, objects)
  assert.deepEqual(selected[2]!.textObjects, objects)
  assert.deepEqual(await owner.bytes(source), original)
  const count = owner.retained
  for (const invalid of [{...style, size: 0}, {...style, matrix: [0, 0, 0, 0, 72, 740]}]) {
    const refused = await owner.request('pdf.edit', {file: source, filename: 'refused.pdf', text: [{...text[0]!, style: invalid}]})
    assert.equal(refused.status, 'failed')
    assert.equal(owner.retained, count)
  }
})

test('PDF content and form edits share one verified pipeline before page extraction', async t => {
  const owner = await fixture(t), source = await owner.store(await readBytes(new URL('./fixtures/documents/text-form.pdf', import.meta.url)))
  const before = (await owner.invoke('read', source)).document
  const object = before.selected[0]!.textObjects.find(object => object.text === 'Original heading')!
  assert.ok(object)
  const field = before.fields.find(field => field.fieldName === 'Name')!
  const text = [{page: 1, index: object.index, before: object.text, value: 'Updated heading'}]
  const contentOnly = await owner.invoke('edit', source, {filename: 'heading.pdf', text})
  assert.deepEqual((await owner.invoke('read', contentOnly.file)).document.fields, before.fields)
  const edited = await owner.invoke('edit', source, {filename: 'combined.pdf', text, pages: [1], fields: [{id: field.id, value: 'Updated form'}]})
  const after = (await owner.invoke('read', edited.file)).document
  assert.equal(after.selected[0]!.textObjects[0]!.text, 'Updated heading')
  assert.match(pageText(after.selected[0]!), /Updated heading/)
  for (const field of before.fields) assert.deepEqual(after.fields.find(item => item.fieldName === field.fieldName)!.fieldValue,
    field.fieldName === 'Name' ? 'Updated form' : field.fieldValue)
})

test('PDF styling cannot discard marked content or page clipping', async t => {
  const owner = await fixture(t), original = await readBytes(new URL('./fixtures/documents/text-styles.pdf', import.meta.url))
  const source = await owner.store(original), before = (await owner.invoke('read', source)).document
  const objects = before.selected[0]!.textObjects
  const style = {font: 'Times-Bold', size: 20, matrix: [1, 0, 0, 1, 72, 740], color: [0, 0, 0]}
  const plain = objects.find(object => object.text === 'Plain heading')!
  assert.ok(plain)
  const count = owner.retained
  for (const value of ['Marked heading', 'Clipped heading']) {
    const target = objects.find(object => object.text === value)!
    assert.ok(target)
    const result = await owner.request('pdf.edit', {file: source, filename: 'refused.pdf', text: [
      {page: 1, index: plain.index, before: plain.text, value: 'Changed first', style},
      {page: 1, index: target.index, before: target.text, value: 'Changed second', style},
    ]})
    assert.equal(result.status, 'failed')
    assert.match(String(result.value), /unmarked, unclipped/)
    assert.equal(owner.retained, count, 'A later refusal must not retain the earlier valid change')
  }
  assert.deepEqual(await owner.bytes(source), original)
})

test('PDF form selection and shared widgets preserve complete values after save and extraction', async t => {
  const owner = await fixture(t), original = await readBytes(new URL('./fixtures/documents/widgets.pdf', import.meta.url))
  const source = await owner.store(original), initial = (await owner.invoke('read', source)).document
  const field = (name: string) => initial.fields.find(field => field.fieldName === name)!
  assert.deepEqual(field('Multiple').fieldValue, ['A', 'C'], 'Inspection must not collapse multiple selected values')
  const changes = [
    {id: field('Check').id, value: false},
    {id: initial.fields.find(field => field.fieldName === 'Radio' && field.buttonValue === 'A')!.id, value: true},
    {id: field('Single').id, value: 'C'},
    {id: field('Multiple').id, value: ['C', 'B']},
    {id: field('Combo').id, value: 'B'},
    {id: field('Editable combo').id, value: 'Custom text'},
    {id: field('Shared text').id, value: 'Both widgets changed'},
  ]
  const edited = await owner.invoke('edit', source, {filename: 'widgets-edited.pdf', fields: changes})
  const after = (await owner.invoke('read', edited.file)).document
  const expected: Record<string, string | string[]> = {Check: 'Off', Radio: 'A', Single: ['C'], Multiple: ['B', 'C'],
    Combo: ['B'], 'Editable combo': ['Custom text'], 'Shared text': 'Both widgets changed'}
  assert.equal(after.fields.length, initial.fields.length)
  for (const field of after.fields) assert.deepEqual(field.fieldValue, expected[field.fieldName], field.fieldName)
  const extracted = await owner.invoke('edit', source, {filename: 'widgets-extracted.pdf', fields: changes, pages: [1]})
  const copied = (await owner.invoke('read', extracted.file)).document
  assert.equal(copied.fields.length, initial.fields.length)
  for (const field of copied.fields) assert.deepEqual(field.fieldValue, expected[field.fieldName], field.fieldName)
  assert.deepEqual(await owner.bytes(source), original)
})

test('PDF refuses invalid selections and ambiguous shared-field edits before retention', async t => {
  const owner = await fixture(t), source = await owner.store(await readBytes(new URL('./fixtures/documents/widgets.pdf', import.meta.url)))
  const initial = (await owner.invoke('read', source)).document
  const field = (name: string) => initial.fields.find(field => field.fieldName === name)!
  const radio = initial.fields.filter(field => field.fieldName === 'Radio')
  const shared = initial.fields.filter(field => field.fieldName === 'Shared text')
  const count = owner.retained
  for (const fields of [
    [{id: field('Single').id, value: ['A', 'C']}],
    [{id: field('Single').id, value: 'not-an-option'}],
    [{id: field('Multiple').id, value: ['A', 'A']}],
    [{id: field('Combo').id, value: 'not-an-option'}],
    [{id: radio.find(field => field.buttonValue === 'B')!.id, value: false}],
    radio.map(field => ({id: field.id, value: true})),
    shared.map(field => ({id: field.id, value: 'Ambiguous'})),
  ]) {
    const result = await owner.request('pdf.edit', {file: source, filename: 'refused.pdf', fields})
    assert.equal(result.status, 'failed', JSON.stringify({fields, result}))
    assert.equal(owner.retained, count, 'Invalid changes must not become retained success results')
  }
})

test('PDF refuses inaccessible operands, invalid edits and invalid documents without retaining a result', async t => {
  const owner = await fixture(t), original = await readBytes(new URL('./fixtures/documents/form.pdf', import.meta.url))
  const source = await owner.store(original), other = await owner.store(Buffer.from('not a PDF'))
  const inspected = (await owner.invoke('read', source)).document
  const locked = inspected.fields.find(field => field.fieldName === 'Read only')!
  assert.equal(locked.readOnly, true)
  const editable = inspected.fields.find(field => field.fieldName === 'Name')!
  const count = owner.retained
  for (const args of [{}, {pages: [2]}, {fields: [{id: 'missing', value: 'lost'}]}, {fields: [{id: locked.id, value: 'lost'}]},
    {fields: [{id: editable.id, value: 'x'.repeat(81)}]}, {fields: [{id: editable.id, value: false}]},
    {fields: [{id: editable.id, value: 'First'}, {id: editable.id, value: 'Second'}]}]) {
    const result = await owner.request('pdf.edit', {file: source, filename: 'refused.pdf', ...args})
    assert.equal(result.status, 'failed')
  }
  assert.equal((await owner.request('pdf.read', {file: other})).status, 'failed')
  assert.equal(owner.retained, count, 'Refused operations retain no output')
  const encrypted = await owner.store(await readBytes(new URL('./fixtures/documents/protected.pdf', import.meta.url)))
  const encryptedCount = owner.retained
  const refusal = await owner.request('pdf.read', {file: encrypted})
  assert.equal(refusal.status, 'failed')
  assert.match(String(refusal.value), /password/i)
  assert.equal(owner.retained, encryptedCount)
  assert.ok(encryptedCount > count)
  const foreign = await owner.entry('other')
  assert.match(String((await foreign('pdf.read', {file: source})).value), /outside the delegated operands/)
  assert.match(String((await owner.request('pdf.edit', {path: 'form.pdf', filename: 'edited.pdf', pages: [1]})).value), /file|path/)
})

test('unnamed PDF widgets cannot be mistaken for one shared field', async t => {
  const owner = await fixture(t), original = await readBytes(new URL('./fixtures/documents/form.pdf', import.meta.url))
  // Equal-length removal preserves this authored fixture's xref offsets.
  const unnamed = Buffer.from(original.toString('latin1').replaceAll(/\/T \((Name|Unchanged)\)/g, value => ' '.repeat(value.length)), 'latin1')
  const source = await owner.store(unnamed), before = (await owner.invoke('read', source)).document
  const fields = before.fields.filter(field => field.fieldName === '')
  assert.equal(fields.length, 2)
  assert.notEqual(fields[0]!.fieldValue, fields[1]!.fieldValue)
  const count = owner.retained
  const result = await owner.request('pdf.edit', {file: source, filename: 'refused.pdf', fields: [{id: fields[0]!.id, value: 'Only this widget'}]})
  assert.equal(result.status, 'failed')
  assert.match(String(result.value), /unambiguous name/)
  assert.equal(owner.retained, count)
  assert.deepEqual(await owner.bytes(source), unnamed)
})

test('PDF worker cancellation finishes without publishing a result', async t => {
  const original = await readBytes(new URL('./fixtures/documents/pages.pdf', import.meta.url)), controller = new AbortController()
  const pending = pdfOperation(original, {operation: 'read'}, controller.signal)
  controller.abort(new Error('PDF operation cancelled'))
  await assert.rejects(pending, /PDF operation cancelled/)
  const next = await pdfOperation(original, {operation: 'read'}, t.signal)
  assert.equal((next.document as unknown as Inspection).pages, 2)
})
