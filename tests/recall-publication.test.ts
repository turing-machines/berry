import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {stringify} from 'yaml'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {HostComponents} from '../composition/components.ts'
import {assemblyConfiguration, buildAssembly, openAssembly} from '../composition/assembly.ts'
import {buildFile} from '../composition/build.ts'
import {buildComposition} from '../native/build.ts'
import {address, type Json} from '../machine/memory/value.ts'
import type {CorpusView, CorpusPage} from '../machine/retrieval.ts'

test('publication preserves original Unicode spans, updates only its source and reads an actual parent result', {timeout: 60000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-recall-publication-'))
  const symbolic = ['index.inspect', 'index.page', 'index.update', 'index.search', "machine.context.read", "computer.read_text"]
  const destination = (name: string) => name.replace(/^index\./, 'retained-index.')
  const connections = (names: string[]) => Object.fromEntries(names.filter(name => name.startsWith('index.')).map(name => [name, destination(name)]))
  const permissions = symbolic.map(destination), declaration = join(directory, 'assembly.yaml')
  await writeFile(declaration, stringify({packages: {"berry/retained-index": {version: "2"}, "berry/local-computer": {version: "2"}}, capabilities: ["machine.context.read"], entry: null, permissions,
    limits: {calls: 64, steps: 160, concurrency: 2, timeout: 20000}}))
  const workspace = join(directory, 'workspace'); await mkdir(workspace)
  const bytes = await buildAssembly(declaration), host = await new HostComponents({workspace, state: join(directory, 'state'), environment: {}}, undefined, assemblyConfiguration(bytes)).open()
  const {machine} = await openAssembly(new MemoryStore(), bytes, host, {}, async () => {throw new Error('Publication fixture permits no network')}, host.code)
  t.after(async () => {await host.close(); await machine.close(); await rm(directory, {recursive: true, force: true})})
  const prepare = (bundle: Uint8Array, names: string[]) => machine.prepare(bundle, names.map(destination), connections(names))
  const run = async (root: string, entry: string, input: Json) => {
    const id = await machine.invoke(root, entry, input, {calls: 64, steps: 160, concurrency: 2, deadline: Date.now() + 20000})
    return {id, outcome: await machine.run(id)}
  }
  const published = await buildFile(fileURLToPath(new URL('../bundles/recall/publication/package.yaml', import.meta.url)), symbolic)
  const root = await prepare(published, ['index.inspect', 'index.page', 'index.update'])
  const reader = buildComposition([{path: 'page.md', content: '---\nname: page\ndescription: Inspect original published passages\nlanguage: javascript\ntools: [index.page]\n---\nexport default (input, tools) => tools["index.page"](input)'}], 'page', [], ['index.page'])
  const read = await prepare(reader, ['index.page'])
  const text = 'A'.repeat(2047) + '🫐' + 'Café original. '.repeat(150)
  const first = await run(root, 'publish_document', {document: 'retained-index', revision: 'r1', text})
  assert.equal(first.outcome.status, 'completed', JSON.stringify(first))
  let selected = first.outcome.content as CorpusView
  const page = (await run(read, 'page', {version: selected.version})).outcome.content as CorpusPage
  assert.equal(page.items.map(item => item.passage.text).join(''), text)
  assert.ok(page.items.length > 1)
  let offset = 0
  for (const {passage, source, contentHash} of page.items) {
    const bytes = Buffer.byteLength(passage.text)
    assert.equal(passage.text.isWellFormed(), true)
    assert.deepEqual(passage.provenance, {document: 'retained-index', revision: 'r1', startByte: offset, endByte: offset + bytes})
    assert.equal(source, address(passage)); assert.equal(contentHash, address(passage.text))
    offset += bytes
  }
  assert.equal(offset, Buffer.byteLength(text))
  const unchanged = await run(root, 'publish_document', {document: 'retained-index', revision: 'r1', text})
  assert.equal(unchanged.outcome.status, 'completed'); assert.deepEqual(unchanged.outcome.content, selected)
  assert.equal(machine.executions.filter(view => view.rootId === unchanged.id).flatMap(view => view.calls)
    .filter(call => call.target?.id === 'retained-index.update').length, 0, 'Identical source publication does not advance State')
  const gap = await run(root, 'publish_document', {document: 'gap', revision: 'r1', text: ' '.repeat(2048) + 'Original tail.'})
  assert.notEqual(gap.outcome.status, 'completed', 'No accepted document may silently omit an original whitespace span')
  assert.equal(machine.executions.filter(view => view.rootId === gap.id).flatMap(view => view.calls)
    .filter(call => call.target?.id === 'retained-index.update').length, 0, 'Unrepresentable complete source refuses before any publication')
  const other = await run(root, 'publish_document', {document: 'other', revision: 'r1', text: 'A separately authorized document.'})
  assert.equal(other.outcome.status, 'completed'); selected = other.outcome.content as CorpusView
  const before = (await run(read, 'page', {version: selected.version})).outcome.content as CorpusPage
  const otherSource = before.items.find(item => item.passage.provenance?.document === 'other')!.source
  const revised = await run(root, 'publish_document', {document: 'retained-index', revision: 'r2', text: 'A shorter new original.'})
  assert.equal(revised.outcome.status, 'completed'); selected = revised.outcome.content as CorpusView
  const after = (await run(read, 'page', {version: selected.version})).outcome.content as CorpusPage
  assert.equal(after.items.length, 2)
  assert.equal(after.items.find(item => item.passage.provenance?.document === 'other')!.source, otherSource)
  assert.equal(after.items.find(item => item.passage.provenance?.document === 'retained-index')!.passage.text, 'A shorter new original.')
  const forgotten = await run(root, 'forget_document', {document: 'retained-index'})
  assert.equal(forgotten.outcome.status, 'completed'); selected = forgotten.outcome.content as CorpusView
  assert.equal(selected.passages, 1)
  const retained = (await run(read, 'page', {version: selected.version})).outcome.content as CorpusPage
  assert.equal(retained.items[0]!.source, otherSource)
  assert.deepEqual(await machine.value(page.items[0]!.source), page.items[0]!.passage, 'Removing current membership preserves original History')

  const fileLibrary = await buildFile(fileURLToPath(new URL('../bundles/recall/files/package.yaml', import.meta.url)), symbolic)
  await assert.rejects(prepare(fileLibrary, ['index.inspect', 'index.page', 'index.update']), /not granted/)
  const fileRoot = await prepare(fileLibrary, ['index.inspect', 'index.page', 'index.update', "computer.read_text"])
  const fileText = 'Line🫐.\n'.repeat(1200)
  await writeFile(join(workspace, 'selected.txt'), fileText)
  const file = await run(fileRoot, 'publish_file', {document: 'workspace-file', path: 'selected.txt'})
  assert.equal(file.outcome.status, 'completed', JSON.stringify(file)); selected = file.outcome.content as CorpusView
  const filePage = (await run(read, 'page', {version: selected.version})).outcome.content as CorpusPage
  const fileItems = filePage.items.filter(item => item.passage.provenance?.document === 'workspace-file')
  assert.equal(fileItems.map(item => item.passage.text).join(''), fileText)
  const reads = machine.executions.filter(view => view.rootId === file.id).flatMap(view => view.calls)
    .filter(call => call.target?.id === "computer.read_text")
  assert.ok(reads.length > 1, 'An actual authorized workspace reader supplies every complete bounded page')
  for (const {passage} of fileItems) assert.equal(passage.provenance!.revision,
    ((await machine.outcome(reads[0]!.outcome!)).content as {version: string}).version)
  const deniedFile = await run(fileRoot, 'publish_file', {document: 'outside', path: '../outside.txt'})
  assert.notEqual(deniedFile.outcome.status, 'completed')
  assert.equal(machine.executions.filter(view => view.rootId === deniedFile.id).flatMap(view => view.calls)
    .filter(call => call.target?.id === 'retained-index.update').length, 0)

  const resultLibrary = await buildFile(fileURLToPath(new URL('../bundles/recall/results/package.yaml', import.meta.url)), symbolic)
  const original = 'Completed original tool result with 🫐, not a preview.'
  const caller = buildComposition([
    {path: 'caller.md', content: `---\nname: caller\ndescription: Publish a previously completed exact child result\nlanguage: javascript\ntools: [produce, publish_result]\n---\nexport default async (input, tools) => {await tools.produce({}); return tools.publish_result(input);}`},
    {path: 'produce.md', content: `---\nname: produce\ndescription: Return an explicit original test string\nlanguage: javascript\n---\nexport default () => ({text: ${JSON.stringify(original)}});`},
  ], 'caller', [], [], [{name: 'publish_result', bundle: resultLibrary, export: 'publish_result'}])
  const callerRoot = await prepare(caller, ['index.inspect', 'index.page', 'index.update', "machine.context.read"])
  const actual = await run(callerRoot, 'caller', {document: 'tool-result', select: '$.parent.calls[0].output.text'})
  assert.equal(actual.outcome.status, 'completed', JSON.stringify(actual))
  selected = actual.outcome.content as CorpusView
  const resultPage = (await run(read, 'page', {version: selected.version})).outcome.content as CorpusPage
  const result = resultPage.items.find(item => item.passage.provenance?.document === 'tool-result')!
  assert.equal(result.passage.text, original)
  assert.equal(result.contentHash, address(original)); assert.equal(result.source, address(result.passage))
  assert.equal(result.passage.provenance!.startByte, 0)
  assert.equal(result.passage.provenance!.endByte, Buffer.byteLength(original))
  const invocation = machine.inspect(actual.id), completed = invocation.calls.find(call => call.target?.definition.name === 'produce')!
  const publication = invocation.calls.find(call => call.target?.definition.name === 'publish_result')!
  assert.equal(completed.outcome?.status, 'completed')
  assert.equal(result.passage.provenance!.revision, actual.id + '/' + publication.id)
  const refused = await run(callerRoot, 'caller', {document: 'private', select: '$.parent.private'})
  assert.notEqual(refused.outcome.status, 'completed')
  assert.equal(machine.executions.filter(view => view.rootId === refused.id).flatMap(view => view.calls)
    .filter(call => call.target?.id === 'retained-index.update').length, 0)
})
