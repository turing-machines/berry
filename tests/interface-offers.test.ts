import {buildFixture} from './fixtures/build.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildComposition, readComposition} from '../native/build.ts'
import {readInterfaces, type InterfaceOffer} from '../machine/interfaces.ts'
import {importBundle, exportBundle} from '../machine/memory/bundle.ts'
import {Memory} from '../machine/memory/memory.ts'
import {presentationFixture, html} from './fixtures/presentation.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {Development} from '../composition/development.ts'
import {developmentAccess} from '../composition/development.ts'

const resources = [{uri: 'file:///index.html', mimeType: 'text/html', blob: Buffer.from(html).toString('base64')}]
const offer: InterfaceOffer = {name: 'notes', title: 'Packaged notes', fallback: 'A durable notes interface.', format: 'html', index: 'file:///index.html', actions: []}
const decode = (bytes: Uint8Array) => {const graph = importBundle(bytes); return readComposition(ref => graph.memory.get(ref), graph.root)}

const builds = buildFixture()

test('interface declarations are exact bundle content and graphics need no synthetic routine', async t => {
  const f = await presentationFixture(); t.after(f.close)
  const before = f.machine.executions.length
  const bytes = buildComposition([], null, [], [], [], resources, [offer])
  const built = decode(bytes)
  assert.deepEqual(built.definition.interfaces, [offer])
  assert.equal(built.routines.length, 0)
  const root = await f.machine.prepare(bytes, [])
  assert.deepEqual(await f.ui.offers(), [], 'Preparation alone is not launcher membership')
  await f.machine.selectInstallation('notes', 0, root)
  const declared = await f.ui.offers()
  assert.equal(declared.length, 1); assert.equal(declared[0]!.root, root)
  assert.equal(declared[0]!.target, undefined)
  assert.deepEqual(await f.ui.surfaces.list(), [], 'Discovery does not publish or mount')
  const [first, retry] = await Promise.all([f.ui.launch(root, 'notes', 'one'), f.ui.launch(root, 'notes', 'one')])
  assert.deepEqual(first, retry)
  const second = await f.ui.launch(root, 'notes', 'two')
  assert.notEqual(first.surface, second.surface)
  const url = await f.ui.mount(first, 'view')
  assert.match(await (await fetch(url)).text(), /Shared form/)
  assert.equal(f.machine.executions.length, before)
})

test('selected revisions change discovery while retained interface actions stay bound to their original roots', async t => {
  const f = await presentationFixture(); t.after(f.close)
  const original = {...offer, entry: 'save', actions: f.configuration.actions.map(({root,...action})=>action)}
  const bytes = buildComposition(f.sources, 'save', ['read_notes'], ["machine.state.read", "machine.state.write"], [], resources, [original])
  await assert.rejects(f.machine.prepare(bytes, []), /requirement|granted|unavailable/)
  const root = await f.machine.prepare(bytes, ["machine.state.read", "machine.state.write"])
  const selected = await f.machine.selectInstallation('notes', 0, root)
  const source = await f.ui.launch(root, 'notes', 'launcher')
  const exact = await f.ui.surfaces.resolve(source)
  const changed = await f.machine.prepare(buildComposition([], null, [], [], [], resources, [{...offer, title: 'New revision'}]), [])
  await f.machine.selectInstallation('notes', selected.version, changed)
  assert.equal((await f.ui.offers())[0]!.root, changed)
  const action = await f.ui.surfaces.accept(source, 'save', 'old target', 'save')
  assert.equal(action.target, exact.actions[0]!.target)
  assert.equal((await f.machine.run(action.executionId!)).status, 'completed')
  assert.deepEqual((await f.machine.state!.get('user', 'ui-notes')).value, ['old target'])
  const next = await f.ui.launch(changed, 'notes', 'launcher')
  assert.notEqual(source.surface, next.surface)
  await f.close()
  const reopened = await presentationFixture(new MemoryStore(await Array.fromAsync(f.store.read()))); t.after(reopened.close)
  assert.deepEqual(await reopened.ui.launch(root, 'notes', 'launcher'), source)
  assert.deepEqual(await reopened.ui.surfaces.resolve(source), exact)
  assert.equal((await reopened.ui.offers())[0]!.root, changed)
})

test('missing assets, duplicate identities and non-public or conversational handlers fail before admission', async t => {
  const f = await presentationFixture(); t.after(f.close)
  const {root: _, ...action} = f.configuration.actions[0]!
  const attempts = [[{...offer, index: 'file:///missing.html'}], [offer, offer], [{...offer, entry: 'absent'}],
    [{...offer, actions: [{...action, entry: 'absent'}]}], [{...offer, actions: [action, action]}], [{...offer, actions: [{...action, uses: 0}]}]]
  for (const declarations of attempts) assert.throws(() => buildComposition(f.sources, 'save', ['read_notes'], ["machine.state.read", "machine.state.write"], [], resources, declarations))
  assert.throws(() => readInterfaces([{...offer, format: '../html'}]), /Invalid interface/i)
  const chat = {path: 'chat.md', content: `---
name: chat
description: Conversation with an optional graphical offer.
model: {select: {operation: generation}}
conversation: true
port: {input: true, output: true, limits: {messages: 16, bytes: 65536, pending: 4}}
---
Respond.`}
  assert.equal(decode(buildComposition([chat], 'chat', [], [], [], resources, [{...offer, entry: 'chat'}])).definition.interfaces?.[0]!.entry, 'chat')
  assert.throws(() => buildComposition([chat], 'chat', [], [], [], resources, [{...offer, actions: [{...action, entry: 'chat'}]}]), /finite/)
  const invalidHTML = buildComposition([], null, [], [], [], [...resources,
    {uri: 'file:///api/hidden', mimeType: 'text/plain', blob: ''}], [offer])
  const prepared = await f.machine.prepare(invalidHTML, [])
  await assert.rejects(f.ui.launch(prepared, offer.name, 'invalid-html'), /reserved/)
  assert.equal((await f.ui.surfaces.list()).length, 0, 'Format validation belongs to renderer admission, before publication')
})

test('receiving a forged interface declaration revalidates it independently of the authoring tool', async t => {
  const f = await presentationFixture(); t.after(f.close)
  const graph = importBundle(buildComposition([], null, [], [], [], resources)), memory = new Memory()
  memory.prepare(Array.from(graph.memory.closure(graph.root), ref => graph.memory.get(ref))).publish()
  const root = memory.put({...graph.memory.get(graph.root) as object, interfaces: [{...offer, actions: f.configuration.actions.map(({root,...action})=>action)}]})
  const before = f.machine.installations.length
  await assert.rejects(f.machine.prepare(exportBundle(memory, root), ["machine.state.read", "machine.state.write"]), /finite public/)
  assert.equal(f.machine.installations.length, before)
})

test('the development build and prepare tools preserve declared interfaces without starting work', async t => {
  const f = await presentationFixture(); t.after(f.close)
  const tools = new Development(developmentAccess(f.machine), [], {calls: 8, steps: 24, concurrency: 1, timeout: 30000}, f.clock, undefined, builds.files).bindings
  const call = async (name: string, input: unknown) => {
    const binding = tools.find(binding => binding.id === name)!
    assert.ok('tool' in binding)
    const result = await binding.tool.execute(input, {id: name, signal: new AbortController().signal})
    assert.equal(result.isError, false, JSON.stringify(result))
    return result.content as any
  }
  const built = await call("machine.package.build", builds.capture({sources: [], resources: [{uri: 'file:///index.html', mimeType: 'text/html', text: html}], interfaces: [offer]}))
  const prepared = await call("machine.package.prepare", {root: built.root})
  assert.deepEqual(prepared.interfaces, [offer]); assert.deepEqual(prepared.exports, [])
  assert.equal(f.machine.executions.length, 0)
})
