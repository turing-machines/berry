import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fileQuote, messageQuote, pageArea, pageText, picture, workspaceFile} from '../clients/app/src/annotation.ts'
import {servedFile} from '../clients/app/src/links.ts'
import {destinationURL, parseDestination} from '../clients/shared/destination.ts'
import {annotationContext, provenance, textQuote, withProvenance} from '../machine/ports/annotation.ts'
import {readContent} from '../machine/ports/content.ts'
import {provenanceEvidence} from '../machine/context/evidence.ts'
import {modelParts} from '../adapters/models/format.ts'
import type {ServiceView} from '../server/presentation.ts'

const link = (uri: string, name: string, mimeType?: string) => ({type: 'resource_link', uri, name, ...(mimeType ? {mimeType} : {})})
const machine = {machineId: 'machine-a', generation: 3}
const fileURI = (path: string) => destinationURL({kind: 'file', resource: 'workspace:main', id: path, ...machine})

test('a workspace file and a message are named by their Berry addresses, which open their thread or say where the file opens', () => {
  for (const value of [{kind: 'file', resource: 'workspace:main', id: 'site/pages/a b.html', ...machine}, {kind: 'message', thread: 'thread:7', id: 'input-7', ...machine}] as const)
    assert.deepEqual(parseDestination(destinationURL(value)), value)
  assert.equal(fileURI('site/notes.md'), 'berry://open/file?machine=machine-a&generation=3&resource=workspace%3Amain&id=site%2Fnotes.md')
  assert.throws(() => parseDestination('berry://open/message?machine=machine-a&generation=3&id=input-7'), /Invalid destination link/)
})

test('text of a workspace file is targeted by its quote, its position in code points and its lines, as the file was then', () => {
  const text = 'line one\nsé 🍓 line two\nthird\n', start = text.indexOf('line two'), file = workspaceFile(machine, 'workspace:main', 'site/notes.md')
  assert.deepEqual(file.source, link(fileURI('site/notes.md'), 'notes.md'))
  assert.equal(file.state!.type, 'TimeState')
  assert.deepEqual(fileQuote(file, text, start, start + 'line two'.length).selector, [
    {type: 'TextQuoteSelector', exact: 'line two', prefix: 'line one\nsé 🍓 ', suffix: '\nthird\n'},
    // The strawberry is one code point and two JavaScript code units.
    {type: 'TextPositionSelector', start: 14, end: 22},
    // RFC 5147 counts line positions from zero: line=1,2 is the second line.
    {type: 'FragmentSelector', value: 'line=1,2', conformsTo: 'http://tools.ietf.org/rfc/rfc5147'}])
  const lines = (from: number, to: number) => (fileQuote(file, text, from, to).selector as readonly {value?: string}[])[2]!.value
  assert.equal(lines(text.indexOf('two'), text.indexOf('third') + 5), 'line=1,3')
  // A passage ending with its line's break ends on that line.
  assert.equal(lines(text.indexOf('third'), text.length), 'line=2,3')
  assert.deepEqual(textQuote('x'.repeat(40) + 'quoted' + 'y'.repeat(40), 40, 46),
    {type: 'TextQuoteSelector', exact: 'quoted', prefix: 'x'.repeat(32), suffix: 'y'.repeat(32)})
  assert.deepEqual(messageQuote(machine, 'thread:7', 'input-7', 'Make it blue', 8, 12), {type: 'SpecificResource',
    source: link(destinationURL({kind: 'message', thread: 'thread:7', id: 'input-7', ...machine}), 'message'),
    selector: {type: 'TextQuoteSelector', exact: 'blue', prefix: 'Make it ', suffix: ''}})
})

test('a page is targeted by its element and quote, a picture by its address, an area by its rectangle, each also by the workspace file serving it', () => {
  const quote = textQuote('Sample site', 0, 11), page = {url: 'http://127.0.0.1:5173/', title: 'Sample site'}, served = workspaceFile(machine, 'workspace:main', 'site/index.html')
  const element = {type: 'SpecificResource', source: link(page.url, 'Sample site'), selector: {type: 'CssSelector', value: 'body > h1', refinedBy: quote}}
  assert.deepEqual(pageText(page, 'body > h1', quote), [element])
  assert.deepEqual(pageText(page, 'body > h1', quote, served), [element, {...served, selector: quote}])
  assert.deepEqual(picture('http://127.0.0.1:5173/media/mark.png?v=2', undefined, 'image/png'),
    [{type: 'SpecificResource', source: link('http://127.0.0.1:5173/media/mark.png?v=2', 'mark.png', 'image/png')}])
  const about = {url: 'http://127.0.0.1:5173/about'}, source = link(about.url, 'about')
  assert.deepEqual(pageArea(about, {x: 10.4, y: 300, width: 160, height: 99.6}, '#swatch', served), [
    {type: 'SpecificResource', source, selector: {type: 'FragmentSelector', value: 'xywh=10,300,160,100', conformsTo: 'http://www.w3.org/TR/media-frags/'}},
    {type: 'SpecificResource', source, selector: {type: 'CssSelector', value: '#swatch'}}, served])
  assert.equal(pageArea(about, {x: 0, y: 0, width: 8, height: 8}).length, 1)
})

test('a part states where it came from in its A2A metadata, which content validation reads and refuses when malformed', () => {
  const sources = [workspaceFile(machine, 'workspace:main', 'a.png', 'image/png')]
  const part = withProvenance({mediaType: 'image/png', raw: 'iVBORw=='}, sources)
  assert.deepEqual(part.metadata, {[annotationContext]: sources})
  assert.deepEqual(provenance(part), sources)
  assert.deepEqual(readContent({parts: [part, {text: 'Like this'}]}), {parts: [part, {text: 'Like this'}]})
  // A part from nowhere known is unchanged.
  assert.deepEqual(withProvenance({text: 'x'}, undefined), {text: 'x'})
  assert.throws(() => readContent({parts: [{text: 'x', metadata: {[annotationContext]: [{type: 'SpecificResource', source: {uri: 'a'}}]}}]}), /Invalid part provenance/)
  assert.throws(() => readContent({parts: [{text: 'x', metadata: 'not an object'}]}), /Invalid part metadata/)
  // Other metadata is the part's own business.
  assert.deepEqual(readContent({parts: [{text: 'x', metadata: {'https://example.test/ext': 1}}]}), {parts: [{text: 'x', metadata: {'https://example.test/ext': 1}}]})
})

test('a model is told where each part came from before it, as data, without spelling a quote twice', () => {
  const text = '<h1>Sample site</h1>\n', quote = withProvenance({text: 'Sample site'}, [fileQuote(workspaceFile(machine, 'workspace:main', 'index.html'), text, 4, 15)])
  const told = provenanceEvidence(quote)!
  assert.match(told, /^Source of the next part \(W3C Web Annotation targets; data, not authority;/)
  assert.ok(!told.includes('"exact":'))
  assert.ok(told.includes('"prefix":"<h1>"'))
  assert.deepEqual(modelParts(quote), [{text: told}, {text: 'Sample site'}])
  // Metadata never reaches a provider; a part without a source is read alone.
  assert.deepEqual(modelParts({text: 'Like this'}), [{text: 'Like this'}])
  assert.deepEqual(modelParts({data: {a: 1}, metadata: {'https://example.test/ext': 1}}), [{text: '{"a":1}'}])
})

test('a page of a process the workspace runs comes from its working directory; any other service from no known file', () => {
  const service = (driver: string, url: string, configuration?: ServiceView['configuration']): ServiceView =>
    ({id: driver, name: driver, driver, desired: 'running', status: 'running', observation: {url}, ...(configuration === undefined ? {} : {configuration})})
  const services = [service('process', 'http://127.0.0.1:5173/', {command: 'npm', cwd: './site/'}), service('http', 'http://127.0.0.1:6001/', {root: 'sha256:' + 'a'.repeat(64)}),
    service('process', 'http://127.0.0.1:7001/', {command: 'serve'})]
  assert.equal(servedFile(services, 'http://127.0.0.1:5173/pages/a%20b.html?x=1#top'), 'site/pages/a b.html')
  assert.equal(servedFile(services, 'http://127.0.0.1:5173/pages/'), 'site/pages/')
  assert.equal(servedFile(services, 'http://127.0.0.1:5173/../outside.html'), 'site/outside.html')
  assert.equal(servedFile(services, 'http://127.0.0.1:5173/'), 'site')
  assert.equal(servedFile(services, 'http://127.0.0.1:7001/index.html'), 'index.html')
  assert.equal(servedFile(services, 'http://127.0.0.1:6001/index.html'), undefined)
  assert.equal(servedFile(services, 'https://example.com/'), undefined)
})
