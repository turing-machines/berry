import {test} from 'node:test'
import assert from 'node:assert/strict'
import {annotationMediaType, fileText, messageAnnotation, pageArea, pageText, picture, quotedMessage, textQuote, workspaceFile} from '../clients/app/src/annotation.ts'
import {servedFile} from '../clients/app/src/links.ts'
import {commentMessage} from '../clients/app/src/selection-comment.ts'
import {readContent} from '../machine/ports/content.ts'
import type {ServiceView} from '../server/presentation.ts'

const link = (uri: string, name: string, mimeType?: string) => ({type: 'resource_link', uri, name, ...(mimeType ? {mimeType} : {})})

test('text of a workspace file is targeted by its quote, its position in code points and its lines', () => {
  const text = 'line one\nsé 🍓 line two\nthird\n', start = text.indexOf('line two')
  assert.deepEqual(fileText('site/notes.md', text, start, start + 'line two'.length), {target: [{type: 'SpecificResource', source: link('site/notes.md', 'notes.md'), selector: [
    {type: 'TextQuoteSelector', exact: 'line two', prefix: 'line one\nsé 🍓 ', suffix: '\nthird\n'},
    // The strawberry is one code point and two JavaScript code units.
    {type: 'TextPositionSelector', start: 14, end: 22},
    // RFC 5147 counts line positions from zero: line=1,2 is the second line.
    {type: 'FragmentSelector', value: 'line=1,2', conformsTo: 'http://tools.ietf.org/rfc/rfc5147'}]}]})
  const lines = (from: number, to: number) => (fileText('a.txt', text, from, to).target[0]!.selector as readonly {value?: string}[])[2]!.value
  assert.equal(lines(text.indexOf('two'), text.indexOf('third') + 5), 'line=1,3')
  // A passage ending with its line's break ends on that line.
  assert.equal(lines(text.indexOf('third'), text.length), 'line=2,3')
  assert.deepEqual(textQuote('x'.repeat(40) + 'quoted' + 'y'.repeat(40), 40, 46),
    {type: 'TextQuoteSelector', exact: 'quoted', prefix: 'x'.repeat(32), suffix: 'y'.repeat(32)})
})

test('text of a page is targeted by the element holding it and its quote, and by the workspace file serving it when that is known', () => {
  const quote = textQuote('Sample site', 0, 11), page = {url: 'http://127.0.0.1:5173/', title: 'Sample site'}
  const element = {type: 'SpecificResource', source: link(page.url, 'Sample site'), selector: {type: 'CssSelector', value: 'body > h1', refinedBy: quote}}
  assert.deepEqual(pageText(page, 'body > h1', quote), {target: [element]})
  assert.deepEqual(pageText(page, 'body > h1', quote, {path: 'site/index.html'}),
    {target: [element, {type: 'SpecificResource', source: link('site/index.html', 'index.html'), selector: quote}]})
  assert.deepEqual(pageText(page, 'body > h1', quote, {unknown: 'Not known.'}),
    {target: [element], body: [{type: 'TextualBody', value: 'Not known.', format: 'text/plain', purpose: 'describing'}]})
})

test('a picture is targeted by its address and by the file serving it; an area by its page rectangle and the element there', () => {
  assert.deepEqual(picture('http://127.0.0.1:5173/media/mark.png?v=2', undefined, 'image/png', {path: 'site/media/mark.png'}), {target: [
    {type: 'SpecificResource', source: link('http://127.0.0.1:5173/media/mark.png?v=2', 'mark.png', 'image/png')},
    {type: 'SpecificResource', source: link('site/media/mark.png', 'mark.png', 'image/png')}]})
  const page = {url: 'http://127.0.0.1:5173/about'}, source = link(page.url, 'about')
  assert.deepEqual(pageArea(page, {x: 10.4, y: 300, width: 160, height: 99.6}, '#swatch'), {target: [
    {type: 'SpecificResource', source, selector: {type: 'FragmentSelector', value: 'xywh=10,300,160,100', conformsTo: 'http://www.w3.org/TR/media-frags/'}},
    {type: 'SpecificResource', source, selector: {type: 'CssSelector', value: '#swatch'}}]})
  assert.equal(pageArea(page, {x: 0, y: 0, width: 8, height: 8}).target.length, 1)
  assert.deepEqual(quotedMessage('input-7'), {target: [{type: 'SpecificResource', source: link('input-7', 'message')}]})
  assert.deepEqual(workspaceFile('sample/photo.png', 'image/png'), {target: [{type: 'SpecificResource', source: link('sample/photo.png', 'photo.png', 'image/png')}]})
})

test('a message carries one Web Annotation of every known source as an A2A data part, and none without one', () => {
  assert.equal(messageAnnotation('Only a comment', [undefined, undefined]), undefined)
  const part = messageAnnotation(' Like this ', [quotedMessage('m1'), undefined, workspaceFile('a.png'), {target: [], body: [{type: 'TextualBody', value: 'Not known.', format: 'text/plain', purpose: 'describing'}]}])
  assert.deepEqual(part, {mediaType: annotationMediaType, data: {'@context': 'http://www.w3.org/ns/anno.jsonld', type: 'Annotation', motivation: 'commenting',
    body: [{type: 'TextualBody', value: 'Like this', format: 'text/plain', purpose: 'commenting'}, {type: 'TextualBody', value: 'Not known.', format: 'text/plain', purpose: 'describing'}],
    target: [...quotedMessage('m1').target, ...workspaceFile('a.png').target]}})
  assert.deepEqual(readContent({parts: [part!]}), {parts: [part]})
  assert.equal('body' in (messageAnnotation('  ', [workspaceFile('a.png')])!.data as object), false)
})

test('a page of a process the workspace runs comes from its working directory; any other service says it is not known', () => {
  const service = (driver: string, url: string, configuration?: ServiceView['configuration']): ServiceView =>
    ({id: driver, name: driver, driver, desired: 'running', status: 'running', observation: {url}, ...(configuration === undefined ? {} : {configuration})})
  const services = [service('process', 'http://127.0.0.1:5173/', {command: 'npm', cwd: './site/'}), service('http', 'http://127.0.0.1:6001/', {root: 'sha256:' + 'a'.repeat(64)}),
    service('process', 'http://127.0.0.1:7001/', {command: 'serve'})]
  assert.deepEqual(servedFile(services, 'http://127.0.0.1:5173/pages/a%20b.html?x=1#top'), {path: 'site/pages/a b.html'})
  assert.deepEqual(servedFile(services, 'http://127.0.0.1:5173/pages/'), {path: 'site/pages/'})
  assert.deepEqual(servedFile(services, 'http://127.0.0.1:5173/../outside.html'), {path: 'site/outside.html'})
  assert.deepEqual(servedFile(services, 'http://127.0.0.1:5173/'), {path: 'site'})
  assert.deepEqual(servedFile(services, 'http://127.0.0.1:7001/index.html'), {path: 'index.html'})
  assert.deepEqual(servedFile(services, 'http://127.0.0.1:6001/index.html'),
    {unknown: 'The workspace file serving http://127.0.0.1:6001/index.html is not known: its service serves an installed site, not a workspace directory.'})
  assert.equal(servedFile(services, 'https://example.com/'), undefined)
})

test('a comment keeps where its quote or area came from', async () => {
  const annotation = workspaceFile('site/index.html')
  assert.deepEqual(await commentMessage({kind: 'text', text: 'Sample site', annotation}, 'Larger', async () => {throw new Error('Text is quoted')}),
    {text: 'Larger', attachments: [], reply: {quote: 'Sample site', annotation}})
  const part = {mediaType: 'image/png', raw: 'iVBORw=='}
  assert.deepEqual(await commentMessage({kind: 'image', image: new Blob([], {type: 'image/png'}), annotation}, 'Darker', async () => part),
    {text: 'Darker', attachments: [{...part, annotation}]})
})
