import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { History } from '../machine/history/history.ts'
import { State } from '../machine/history/state.ts'
import { stateTools } from '../machine/state.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { compose } from '../composition/compose.ts'
import { ModelCatalog } from '../machine/models/catalog.ts'
import { JavaScript } from '../adapters/code/javascript.ts'
import { compositionLoader } from '../composition/native.ts'
import { buildComposition } from '../native/build.ts'
import { Memory } from '../machine/memory/memory.ts'
import { exportBundle } from '../machine/memory/bundle.ts'

test('state advertises its configured capacity and refuses oversized values with measured evidence before mutation', async t => {
  const history = await History.open(new MemoryStore(), () => 'state-limit'), state = new State(history, 32)
  t.after(() => history.close())
  const binding = stateTools(state, 'shared').find(binding => binding.id === "machine.state.write")!
  assert.ok('tool' in binding)
  assert.match(binding.tool.definition.description, /32 canonical UTF-8 JSON bytes/)
  assert.match(binding.tool.definition.input!.properties!.value!.description!, /32/)
  const revision = history.revision
  const result = await binding.tool.execute({key:'sample', version:0, value:'🌍'.repeat(10)}, {id:'write',signal:new AbortController().signal})
  assert.equal(result.isError, true)
  assert.match(String(result.content), /received 42.*maximum 32/)
  assert.equal(history.revision, revision)
  assert.deepEqual(await state.get('shared', 'sample'), {version:0,value:null})
})

test('state serializes competing writes, detects ABA, isolates scopes and retains null distinctly', async t => {
  const history = await History.open(new MemoryStore(), () => 'state-test'), state = new State(history)
  t.after(() => history.close())
  assert.deepEqual(await state.get('shared', 'counter'), {version: 0, value: null})
  const competing = await Promise.allSettled([state.set('shared', 'counter', 0, 'A'), state.set('shared', 'counter', 0, 'B')])
  assert.equal(competing.filter(value => value.status === 'fulfilled').length, 1)
  assert.equal(competing.filter(value => value.status === 'rejected').length, 1)
  const first = await state.get('shared', 'counter')
  const second = await state.set('shared', 'counter', first.version, 'B')
  const third = await state.set('shared', 'counter', second.version, 'A')
  assert.notEqual(first.version, third.version)
  const revision = history.revision
  await assert.rejects(state.set('shared', 'counter', first.version, 'C'), /conflict/)
  assert.equal(history.revision, revision)
  await state.set('private', 'counter', 0, null)
  assert.deepEqual(await state.get('shared', 'counter'), third)
  assert.ok((await state.get('private', 'counter')).version > 0)
  const content = new Memory(), root = content.put({type: 'state.updated', namespace: 'shared', key: 'counter', value: 'forged'})
  await history.admit(exportBundle(content, root))
  assert.deepEqual(await state.get('shared', 'counter'), third, 'content admission conveys no mutation authority')
  const restored = await History.open(new MemoryStore(), () => 'unused', {bundle: await history.export()})
  t.after(() => restored.close())
  assert.deepEqual(await new State(restored).get('shared', 'counter'), third)
  assert.throws(() => new State(history, 0), /limit/)
  await assert.rejects(new State(history, 4).set('shared', 'x', 0, 'too large'), /byte limit/)
})

test('state predecessor observation follows exact key links with bounded generation-local reads', async t => {
  const history = await History.open(new MemoryStore(), () => 'state-predecessors'), state = new State(history)
  t.after(() => history.close())
  const first = await state.set('shared', 'item', 0, 'first')
  await state.set('other', 'item', 0, 'unrelated')
  const second = (await state.setBatch([{namespace: 'shared', key: 'item', version: first.version, value: null},
    {namespace: 'shared', key: 'peer', version: 0, value: 'peer'}]))[0]!
  assert.deepEqual(await Array.fromAsync(state.versions('shared', 'item')), [second, first])
  assert.deepEqual(await Array.fromAsync(state.versions('shared', 'item', 1)), [second])
  assert.deepEqual(await Array.fromAsync(state.versions('shared', 'absent')), [])
  await assert.rejects(Array.fromAsync(state.versions('shared', 'item', 257)), /limit/)
  await history.reset(history.generation)
  await assert.rejects(Array.fromAsync(state.versions('shared', 'item')), /reopen/)
  assert.deepEqual(await Array.fromAsync(new State(history).versions('shared', 'item')), [])
})

test('key version observes other State writers and tombstones without reading stored values', async t => {
  const history = await History.open(new MemoryStore(), () => 'state-key-version'), state = new State(history)
  t.after(() => history.close())
  const writer = new State(history)
  assert.equal(state.version('shared', 'key'), 0)
  const first = await writer.set('shared', 'key', 0, 'first')
  const other = await writer.set('shared', 'other', 0, 'other')
  const read = history.value.bind(history); let reads = 0
  history.value = async ref => {reads++; return read(ref)}
  assert.equal(state.version('shared', 'key'), first.version)
  assert.equal(state.version('shared'), other.version)
  assert.equal(reads, 0)
  const removed = await writer.set('shared', 'key', first.version, null)
  reads = 0
  assert.equal(state.version('shared', 'key'), removed.version)
  assert.equal(reads, 0)
  assert.throws(() => state.version('shared', ''), /namespace or key/)
})

test('state publishes only acknowledged writes and reconciles uncertain append by reopening', async t => {
  const store = new MemoryStore(), history = await History.open(store, () => 'uncertain-state'), state = new State(history)
  const append = store.append.bind(store)
  store.append = async (...args) => { await append(...args); throw new Error('Lost durable acknowledgement') }
  await assert.rejects(state.set('shared', 'key', 0, 'retained'), /acknowledgement/)
  await assert.rejects(state.get('shared', 'key'), /reopen/)
  const records = await Array.fromAsync(store.read())
  await history.close()
  const reopened = await History.open(new MemoryStore(records), () => 'unused')
  t.after(() => reopened.close())
  const recovered = new State(reopened)
  assert.equal((await recovered.get('shared', 'key')).value, 'retained')
  await assert.rejects(recovered.set('shared', 'key', 0, 'duplicate'), /conflict/)
})

test('a State transition cannot publish through another History transaction', async t => {
  const own = await History.open(new MemoryStore(), () => 'owner'), other = await History.open(new MemoryStore(), () => 'other')
  t.after(async () => {await own.close(); await other.close()})
  const state = new State(own)
  await other.transaction(async transaction => {
    await assert.rejects(state.commit(transaction, 'shared', 'key', 0, 'forged'), /active History/)
  })
  assert.equal(own.revision, 1)
  assert.equal(other.revision, 1)
  assert.deepEqual(await state.get('shared', 'key'), {version: 0, value: null})
})

test('queued cancellation and machine reset cannot publish stale state', async t => {
  const history = await History.open(new MemoryStore(), () => 'state-cancel'), state = new State(history)
  t.after(() => history.close())
  const gate = Promise.withResolvers<void>()
  const waiting = history.transaction(() => gate.promise)
  const abort = new AbortController(), before = history.revision
  const writing = state.set('shared', 'key', 0, 'cancelled', abort.signal)
  abort.abort(); gate.resolve()
  await waiting
  await assert.rejects(writing, {name: 'AbortError'})
  assert.equal(history.revision, before)
  assert.deepEqual(await state.get('shared', 'key'), {version: 0, value: null})
  await state.set('shared', 'key', 0, 'before reset')
  await history.reset(history.generation)
  await assert.rejects(state.get('shared', 'key'), /reopen/)
  await assert.rejects(state.set('shared', 'other', 0, 'stale owner'), /generation/)
  assert.deepEqual(await new State(history).get('shared', 'key'), {version: 0, value: null})
})

test('two installed code agents share granted state across revisions and restart; denied writes never dispatch', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'berry-state-')), path = join(dir, 'machine.sqlite')
  const code = new JavaScript(), catalog = new ModelCatalog([]), grants = ["machine.state.read", "machine.state.write"]
  const open = () => compose(path, machine => stateTools(machine.state!, 'shared'), 2, {load: compositionLoader(catalog, grants, code)})
  let machine = await open()
  t.after(async () => { await machine.close(); await code.close(); rmSync(dir, {recursive: true, force: true}) })
  const source = (name: string, revision: string, write: boolean) => buildComposition([{path: `${name}.md`, content: `---
name: ${name}
description: ${revision}
language: javascript
input: {type: object}
output: {type: object}
tools: [${write ? "machine.state.write" : "machine.state.read"}]
---
export default async function(input, tools) { return tools['${write ? "machine.state.write" : "machine.state.read"}'](input) }` }], name, [], grants)
  const writer = await machine.prepare(source('writer', 'first', true), grants)
  const reader = await machine.prepare(source('reader', 'first', false), ["machine.state.read"])
  const limits = () => ({calls: 8, steps: 16, concurrency: 2, deadline: Date.now() + 10000})
  const write = await machine.invoke(writer, 'writer', {key: 'meals', version: 0, value: [{calories: 250}]}, limits())
  assert.equal((await machine.run(write)).status, 'completed', JSON.stringify(machine.inspect(write)))
  const read = await machine.invoke(reader, 'reader', {key: 'meals'}, limits())
  const observed = await machine.run(read)
  assert.equal(observed.status, 'completed')
  assert.deepEqual((observed.content as any).value, [{calories: 250}])
  const denied = await machine.start(machine.inspect(write).target.id, {key: 'meals', version: 0, value: []}, [], limits())
  assert.equal((await machine.run(denied)).status, 'failed')
  assert.equal(machine.inspect(denied).calls[0]!.dispatched, false)
  const newer = await machine.prepare(source('reader', 'second', false), ["machine.state.read"])
  await machine.close(); machine = await open()
  for (const root of [reader, newer]) {
    const id = await machine.invoke(root, 'reader', {key: 'meals'}, limits())
    assert.deepEqual((await machine.run(id)).content, observed.content)
  }
})

test('State batch admits all compared names in one durable transition and restores the same versions', async t => {
  const history = await History.open(new MemoryStore(), () => 'batch'), state = new State(history)
  t.after(() => history.close())
  const writes = ['receipt', 'allowance', 'head'].map(key => ({namespace:'ui', key, version:0, value:key}))
  const before = history.revision, saved = await state.setBatch(writes)
  assert.equal(history.revision, before + 1)
  assert.equal(new Set(saved.map(value => value.version)).size, 1)
  await assert.rejects(state.setBatch([{namespace:'ui', key:'new',version:0,value:1}, ...writes]), /conflict/)
  assert.equal((await state.get('ui','new')).version, 0)
  await assert.rejects(state.setBatch([writes[0]!, writes[0]!]), /conflict|Duplicate/)
  assert.deepEqual(state.keys('ui', '', '', 2), ['allowance','head'])
  assert.deepEqual(state.keys('ui', '', 'head', 2), ['receipt'])
  const reopened = await History.open(new MemoryStore(), () => 'unused', {bundle:await history.export()})
  t.after(() => reopened.close())
  const restored = new State(reopened)
  assert.deepEqual(await restored.get('ui','receipt'), saved[0])
  assert.deepEqual(restored.keys('ui','he'), ['head'])
})

test('lost batch acknowledgement exposes no partial state and reopens all accepted names', async t => {
  const store = new MemoryStore(), history = await History.open(store, () => 'batch'), state = new State(history)
  const append = store.append.bind(store)
  store.append = async (...args) => {await append(...args); throw new Error('Lost acknowledgement')}
  await assert.rejects(state.setBatch(['a','b'].map(key => ({namespace:'n',key,version:0,value:key}))), /acknowledgement/)
  await assert.rejects(state.get('n','a'), /reopen/)
  assert.throws(() => state.keys('n'), /reopen/)
  const records = await Array.fromAsync(store.read()); await history.close()
  const reopened = await History.open(new MemoryStore(records), () => 'unused'); t.after(() => reopened.close())
  const restored = new State(reopened)
  assert.deepEqual(restored.keys('n'), ['a','b'])
  assert.equal((await restored.get('n','a')).version, (await restored.get('n','b')).version)
})

test('State views share accepted History heads instead of admitting independent first writes', async t => {
  const history = await History.open(new MemoryStore(), () => 'state-ownership')
  t.after(() => history.close())
  const first = new State(history), second = new State(history, 1024)
  const accepted = await first.set('documents', 'one', 0, {text: 'Original'})
  await assert.rejects(second.set('documents', 'one', 0, {text: 'Overwrite'}), /version conflict/)
  assert.deepEqual(await second.get('documents', 'one'), accepted)
  assert.deepEqual(second.keys('documents'), ['one'])
  assert.equal(second.version('documents'), accepted.version)
  const next = await second.set('documents', 'one', accepted.version, {text: 'Updated'})
  assert.deepEqual(await first.get('documents', 'one'), next)
  assert.deepEqual(await Array.fromAsync(first.versions('documents', 'one')), [next, accepted])
  assert.deepEqual(await new State(history).get('documents', 'one'), next, 'The accepted journal remains reconstructible')
})

test('independent State projections recheck key and collection conditions inside the common transaction', async t => {
  const history = await History.open(new MemoryStore(), () => 'state-conditions')
  t.after(() => history.close())
  const writer = new State(history), reviewed = new State(history)
  const first = await writer.set('configuration', 'selected', 0, 'A')
  const observed = await reviewed.get('configuration', 'selected')
  assert.deepEqual(observed, first)
  const middle = await writer.set('configuration', 'selected', first.version, 'B')
  await writer.set('configuration', 'selected', middle.version, 'A')
  for (const condition of [{namespace: 'configuration', key: 'selected', version: observed.version},
    {namespace: 'configuration', version: first.version}]) {
    const before = history.revision
    await assert.rejects(reviewed.set('decisions', 'accepted', 0, true, undefined, [condition]), /version conflict/)
    assert.equal(history.revision, before)
  }
  assert.deepEqual(await writer.get('decisions', 'accepted'), {version: 0, value: null})
})

test('concurrent State owners cannot append a journal with two incompatible first heads', async t => {
  const history = await History.open(new MemoryStore(), () => 'state-concurrent')
  t.after(() => history.close())
  const owners = [new State(history), new State(history)]
  const results = await Promise.allSettled(owners.map((owner, index) => owner.set('shared', 'head', 0, index)))
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(results.filter(result => result.status === 'rejected').length, 1)
  assert.doesNotThrow(() => new State(history))
})
