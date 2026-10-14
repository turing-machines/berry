import {OpenRouterComponent} from '../components/openrouter/component.ts'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, unlinkSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { machineClient, cli } from './fixtures/cli.ts'
import { readdir } from 'node:fs/promises'
import { writeBundle } from '../clients/cli/export.ts'
import { stringify } from 'yaml'
import { Memory, reference } from '../machine/memory/memory.ts'
import { exportBundle, importBundle } from '../machine/memory/bundle.ts'
import { address, encode } from '../machine/memory/value.ts'
import { History } from '../machine/history/history.ts'
import {createRecord} from '../machine/history/record.ts'
import { Control } from '../machine/control/control.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { FileStore } from '../adapters/stores/file.ts'
import { buildAssembly, openAssembly, startAssembly, checkAssembly } from '../composition/assembly.ts'
import { compose } from '../composition/compose.ts'
import { HostComponents } from '../composition/components.ts'
import type { Binding } from '../machine/control/step.ts'
import { FaultStore, TestClock, limits as executionLimits, program, setup, tool } from './helpers.ts'

const noNetwork: typeof fetch = async () => { throw new Error('Unexpected network request') }
const limits = { calls: 4, steps: 8, concurrency: 2, timeout: 60_000 }
function directory(t: TestContext): string {
  const path = mkdtempSync(join(tmpdir(), 'berry-bundle-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}

test('history exports the latest closed prefix, restores its identity, and never publishes failed content', async () => {
  const store = new FaultStore(), history = await History.open(store, () => 'bundle-history')
  const leaf = 'retained', parent = { dependency: reference(address(leaf)) }
  await history.commit(1, [{ type: 'first' }], [parent, leaf])
  const snapshot = (await history.export())
  const imported = importBundle(snapshot)
  assert.equal(imported.root, address(history.commits.at(-1)!))
  assert.deepEqual(imported.memory.get(address(parent)), parent)
  const origin = address(history.commits[0]!)
  assert.equal(importBundle(exportBundle(imported.memory, origin)).memory.size, 1)
  await history.commit(2, [{ type: 'second' }], ['later private content'])
  assert.equal(imported.memory.has(address('later private content')), false)
  const restored = await History.open(new MemoryStore(), () => { throw new Error('Must preserve identity') }, { bundle: snapshot })
  assert.equal(restored.machineId, history.machineId)
  assert.equal(restored.revision, 2)
  assert.deepEqual((await restored.export()), snapshot)
  await restored.commit(2, [{ type: 'continued' }])
  await restored.reset(restored.generation)
  const reset = await History.open(new MemoryStore(), () => 'unused', { bundle: await restored.export() })
  assert.equal(reset.generation, 3)
  assert.equal(reset.machineId, history.machineId)
  assert.equal(importBundle((await reset.export())).memory.size, 1)
  await reset.commit(reset.revision, [{ type: 'after reset' }])
  await assert.rejects(async () => (await reset.value(address(leaf))), /Unknown/)
  await reset.close()
  store.failAt = history.revision
  await assert.rejects(async () => await history.commit(history.revision, [{}], ['uncommitted']), /failure/)
  await assert.rejects(async () => (await history.value(address('uncommitted'))), /Unknown/)
  await assert.rejects(async () => (await history.export()), /unavailable/)
  await history.close()
  await restored.close()
})

test('a streamed history pins its prefix and budget before later commits and restores with an explicit allowance', async t => {
  const history = await History.open(new MemoryStore(), () => 'streamed-history')
  t.after(() => history.close())
  await history.commit(history.revision, [{ type: 'first' }], ['retained'])
  const expected = (await history.export()), allowance = { bytes: expected.length, values: 3 }
  const stream = history.exportStream(undefined, allowance)
  allowance.bytes = 1
  await history.commit(history.revision, [{ type: 'later' }], ['excluded'])
  assert.deepEqual(Buffer.concat(await Array.fromAsync(stream)), Buffer.from(expected))
  await assert.rejects(History.open(new MemoryStore(), () => 'unused', { bundle: expected, capacity: 256, bundleLimits: { bytes: expected.length - 1, values: 3 } }), /byte limit/)
  const restored = await History.open(new MemoryStore(), () => 'unused', { bundle: expected, capacity: 256, bundleLimits: { bytes: expected.length, values: 3 } })
  t.after(() => restored.close())
  assert.deepEqual((await restored.export()), expected)
  await assert.rejects(async () => (await restored.value(address('excluded'))), /Unknown/)
})

test('streamed file export publishes only complete content and preserves existing destinations', async t => {
  const dir = directory(t), path = join(dir, 'history.bundle'), abort = new AbortController()
  const chunk = Uint8Array.of(1, 2, 3)
  function* failure() { yield chunk; throw new Error('Export failed') }
  await assert.rejects(writeBundle(path, failure(), abort.signal), /Export failed/)
  assert.deepEqual(await readdir(dir), [])
  function* cancelled() { yield chunk; abort.abort(); yield chunk }
  await assert.rejects(writeBundle(path, cancelled(), abort.signal), /abort/i)
  assert.deepEqual(await readdir(dir), [])
  const signal = new AbortController().signal
  await writeBundle(path, [chunk], signal)
  assert.deepEqual(readFileSync(path), Buffer.from(chunk))
  await assert.rejects(writeBundle(path, [Uint8Array.of(9)], signal), /EEXIST/)
  assert.deepEqual(readFileSync(path), Buffer.from(chunk))
  assert.deepEqual(await readdir(dir), ['history.bundle'])
})

test('invalid restoration leaves storage empty; an existing history cannot be overwritten', async t => {
  const dir = directory(t), path = join(dir, 'state.sqlite')
  const memory = new Memory()
  const origin = memory.put({ version: 1, machineId: 'import-test', sequence: 0, previous: null, events: [], values: [] })
  const invalid = memory.put({ version: 1, machineId: 'import-test', sequence: 2, previous: reference(origin), events: [{}], values: [] })
  await assert.rejects(async () => await History.open(new FileStore(path), () => 'unused', { bundle: exportBundle(memory, invalid) }), /Corrupt/)
  const empty = new FileStore(path)
  assert.deepEqual(await Array.fromAsync(empty.read()), [])
  await empty.close()
  const history = await History.open(new FileStore(path), () => 'existing')
  const snapshot = (await history.export())
  await history.close()
  await assert.rejects(async () => await History.open(new FileStore(path), () => 'unused', { bundle: snapshot }), /empty storage/)
  const reopened = await History.open(new FileStore(path), () => 'unused')
  assert.deepEqual((await reopened.export()), snapshot)
  await reopened.close()
  const malformed = memory.put({ version: 1, machineId: 'import-test', sequence: 1,
    previous: reference(origin), events: [{ type: 'unknown-event' }], values: [] })
  const destination = join(dir, 'invalid-machine.sqlite')
  await assert.rejects(async () => await compose(destination, [], 1, { bundle: exportBundle(memory, malformed) }))
  assert.equal(existsSync(destination), false)
})

test('restoring dispatched work retains uncertainty and cannot repeat its external effect', async () => {
  let effects = 0
  const bindings = [program(({ state, results }) => state === null
    ? { state: [], consume: [], calls: [{ target: 'echo', args: 'effect' }] }
    : { state: [], consume: results.map(result => result.id), calls: [],
      result: { status: 'completed', content: results.map(result => result.outcome.status) } }),
  tool(async (_args, call) => {
    effects++
    await new Promise<never>((_, reject) => call.signal.addEventListener('abort', () => reject(new Error('Closed')), { once: true }))
    throw new Error('Unreachable')
  })]
  const first = await setup(bindings)
  const id = await first.control.start('main', undefined, ['echo'], executionLimits)
  await first.control.pump()
  assert.equal(effects, 1)
  const view = first.control.view(id), snapshot = (await first.history.export())
  await first.control.close()
  const history = await History.open(new MemoryStore(), () => 'unused', { bundle: snapshot })
  const restored = (await Control.open(history, new Bindings(bindings), new TestClock(), 1))
  try {
    assert.deepEqual(restored.view(id), view)
    await restored.run(id)
    assert.equal(restored.view(id).calls[0]!.outcome?.status, 'unknown')
    assert.equal(effects, 1)
  } finally { await restored.close() }
})

test('SQLite restoration is atomic even if a later record insertion fails', async t => {
  const dir = directory(t), path = join(dir, 'atomic.sqlite'), store = new FileStore(path)
  t.after(() => store.close())
  const origin = (sequence: number) => encode(createRecord({version: 1, machineId: 'atomic-restore', sequence, previous: null, events: [], values: []}, {}, () => false))
  await assert.rejects(() => store.initialize([{ sequence: 0, record: origin(0) },
    { sequence: 1, record: null as unknown as string }]))
  assert.deepEqual(await Array.fromAsync(store.read()), [])
  const record = origin(8)
  await store.initialize([{ sequence: 8, record }])
  await assert.rejects(() => store.initialize([{ sequence: 0, record: 'replacement' }]), /empty storage/)
  assert.deepEqual(await Array.fromAsync(store.read()), [record])
  await store.close()
})

test('native startup runs from built definitions after source removal, using receiver credentials', async t => {
  const dir = directory(t), source = join(dir, 'assembly.yaml'), routine = join(dir, 'entry.md')
  writeFileSync(routine, '---\nname: greeting\ndescription: Greet the user.\nmodel:\n  select:\n    operation: generation\n---\nSay hello from the bundled instructions.\n')
  writeFileSync(join(dir, 'package.yaml'), "kind: agent\nname: test/greeting\nversion: \"1\"\ntitle: Test agent\ndescription: Controlled application fixture\nentry: greeting\n")
  writeFileSync(source, stringify({ models: { preference: ['openrouter-haiku'] },
    packages: {"test/greeting": {version: "1", source: './package.yaml'}}, entry: "test/greeting", startup: true, permissions: ['openrouter-haiku'], limits }))
  const bytes = await buildAssembly(source)
  assert.deepEqual(await buildAssembly(source), bytes)
  assert.equal(new TextDecoder().decode(bytes).includes(dir), false)
  for (const path of [source, routine]) unlinkSync(path)
  let calls = 0
  const send: typeof fetch = async (_url, init) => {
    calls++
    const body = String(init?.body)
    assert.match(body, /Say hello from the bundled instructions/)
    return Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Hello from the bundle' } }] })
  }
  const installed = {bind: () => [], activeProviders: () => [new OpenRouterComponent()]}
  await assert.rejects(() => openAssembly(new MemoryStore(), bytes, installed, {}, send), /unavailable/)
  const {machine, assembly} = await openAssembly(join(dir, 'machine.sqlite'), bytes, installed, {openrouter: 'receiver-only-key'}, send)
  assert.equal(calls, 0)
  const id = (await startAssembly(machine, assembly, Date.now()))!
  assert.deepEqual(await machine.run(id), { status: 'completed', content: 'Hello from the bundle' })
  assert.equal(calls, 1)
  const view = machine.inspect(id), snapshot = (await machine.export())
  assert.equal(new TextDecoder().decode(snapshot).includes('receiver-only-key'), false)
  await machine.close()
  const restored = await compose(join(dir, 'restored.sqlite'), assembly.bindings, 2, { bundle: snapshot, load: assembly.load })
  try {
    assert.deepEqual(restored.inspect(id), view)
    checkAssembly(restored, assembly)
    assert.deepEqual(await restored.run(id), await restored.outcome(view.outcome!))
    assert.equal(calls, 1)
  } finally {await restored.close()}
})

test('two bundle roots select different startup entries on the same machine implementation', async t => {
  const dir = directory(t), path = join(dir, 'assembly.yaml')
  const bindings: Binding[] = ['first', 'second'].map(id => ({ id, version: '1', definition: { name: id, description: id },
    step: () => ({ state: null, consume: [], calls: [], result: { status: 'completed', content: id } }) }))
  const bundles = await Promise.all(bindings.map(async binding => {
    writeFileSync(path, stringify({ capabilities: [binding.id], entry: binding.id, startup: true, permissions: [], limits }))
    return await buildAssembly(path)
  }))
  unlinkSync(path)
  for (const [index, bytes] of bundles.entries()) {
    await assert.rejects(() => openAssembly(new MemoryStore(), bytes, [], {}, noNetwork), /not installed/)
    const {machine, assembly} = await openAssembly(join(dir, `${index}.sqlite`), bytes, bindings, {}, noNetwork)
    try { assert.deepEqual(await machine.run((await startAssembly(machine, assembly, Date.now()))!), { status: 'completed', content: bindings[index]!.id }) }
    finally { await machine.close() }
  }
})

test('CLI archive export is atomic and bounded; restore requires empty offline storage', async t => {
  const dir = directory(t), state = join(dir, 'state.sqlite'), exported = join(dir, 'history.bundle'), restored = join(dir, 'restored.sqlite')
  const host = await machineClient(t, state, 'examples/machines/text/machine.yaml')
  const receipt = {executionId: await host.machine.start(host.assembly.entry!.target, 'One two three', host.assembly.entry!.permissions,
    {...limits, deadline: Date.now() + limits.timeout}, 'archive')}
  const completed = await host.run('wait', receipt.executionId)
  assert.deepEqual(completed.outcome, {status: 'completed', content: 'Words: 3'})
  await host.run('export', exported)
  const refused = join(dir, 'refused.bundle')
  await assert.rejects(host.run('export', refused, '--max-bytes', '1'), /byte limit/)
  assert.equal(existsSync(refused), false)
  const denied = join(dir, 'denied.sqlite')
  await cli(['restore', exported, denied, '--max-values', '1'], {}, false)
  assert.equal(existsSync(denied), false)
  await cli(['restore', exported, restored])
  const copy = await machineClient(t, restored, 'examples/machines/text/machine.yaml')
  assert.deepEqual((await copy.run('inspect', receipt.executionId)).outcome, completed.outcome)
  await copy.close()
  assert.match(await cli(['restore', exported, restored], {}, false), /empty storage/)
  const before = readFileSync(exported)
  await assert.rejects(host.run('export', exported), /EEXIST/)
  assert.deepEqual(readFileSync(exported), before)
})

test('valid bytes with an unsupported root or invalid native definition cannot become an assembly', async () => {
  const installed = await new HostComponents().open()
  try {
    const memory = new Memory(), data = memory.put('ordinary data')
    await assert.rejects(() => openAssembly(new MemoryStore(), exportBundle(memory, data), installed, {}, noNetwork), /not an assembly/)
    const invalid = memory.put({ source: { definition: { name: 'bad', description: 'Invalid instructions' }, model: { select: { operation: 'generation' } }, tools: [], instructions: '' }, references: [] })
    const composition = memory.put({ implementation: 'composition-v1', routines: [reference(invalid)], exports: [], requirements: [], entry: 'bad' })
    const root = memory.put({ implementation: 'assembly-v1', capabilities: [], packages: [{id: 'app', package: './package.yaml', content: reference(composition)}], entry: 'app', permissions: [], limits })
    await assert.rejects(() => openAssembly(new MemoryStore(), exportBundle(memory, root), [], {}, noNetwork), /instructions are empty/)
    const history = await History.open(new MemoryStore(), () => 'wrong-root')
    await assert.rejects(async () => openAssembly(new MemoryStore(), (await history.export()), [], {}, noNetwork), /not an assembly/)
    await history.close()
    const missing = JSON.parse(new TextDecoder().decode(exportBundle(memory, root)))
    missing.values = missing.values.slice(-1)
    assert.throws(() => importBundle(new TextEncoder().encode(encode(missing))), /Unresolved|missing/)
  } finally { await installed.close() }
})
