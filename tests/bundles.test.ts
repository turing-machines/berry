import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, unlinkSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import { writeBundle } from '../clients/cli/export.ts'
import { stringify } from 'yaml'
import { Memory, reference } from '../machine/memory/memory.ts'
import { exportBundle, importBundle } from '../machine/memory/bundle.ts'
import { address, encode } from '../machine/memory/value.ts'
import { History } from '../machine/history/history.ts'
import { Control } from '../machine/control/control.ts'
import { Bindings } from '../machine/control/bindings.ts'
import { MemoryStore } from '../adapters/stores/memory.ts'
import { FileStore } from '../adapters/stores/file.ts'
import { buildAssembly, loadBundle, startAssembly, checkAssembly } from '../composition/assembly.ts'
import { compose } from '../composition/compose.ts'
import { components } from '../composition/components.ts'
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
  await assert.rejects(() => store.initialize([{ sequence: 0, record: 'first' },
    { sequence: 1, record: null as unknown as string }]))
  assert.deepEqual(await Array.fromAsync(store.read()), [])
  const record = JSON.stringify({ commit: { sequence: 8 } })
  await store.initialize([{ sequence: 8, record }])
  await assert.rejects(() => store.initialize([{ sequence: 0, record: 'replacement' }]), /empty storage/)
  assert.deepEqual(await Array.fromAsync(store.read()), [record])
  await store.close()
})

test('native startup runs from built definitions after source removal, using receiver credentials', async t => {
  const dir = directory(t), source = join(dir, 'assembly.yaml'), routine = join(dir, 'entry.md'), catalog = join(dir, 'models.yaml')
  writeFileSync(catalog, readFileSync('assemblies/models.yaml'))
  writeFileSync(routine, '---\nname: greeting\ndescription: Greet the user.\nmodel:\n  select:\n    operation: generation\n---\nSay hello from the bundled instructions.\n')
  writeFileSync(source, stringify({ models: { catalog: 'models.yaml', connections: ['openrouter-haiku'] },
    routines: ['entry.md'], entry: 'greeting', startup: true, permissions: ['openrouter-haiku'], limits }))
  const bytes = buildAssembly(source)
  assert.deepEqual(buildAssembly(source), bytes)
  assert.equal(new TextDecoder().decode(bytes).includes(dir), false)
  for (const path of [source, routine, catalog]) unlinkSync(path)
  let calls = 0
  const send: typeof fetch = async (_url, init) => {
    calls++
    const body = String(init?.body)
    assert.match(body, /Say hello from the bundled instructions/)
    return Response.json({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Hello from the bundle' } }] })
  }
  assert.throws(() => loadBundle(bytes, [], {}, send), /no credentials/)
  const assembly = loadBundle(bytes, [], { openrouter: 'receiver-only-key' }, send)
  assert.equal(calls, 0)
  const path = join(dir, 'machine.sqlite'), machine = await compose(path, assembly.bindings, 2)
  const id = (await startAssembly(machine, assembly, Date.now()))!
  assert.deepEqual(await machine.run(id), { status: 'completed', content: 'Hello from the bundle' })
  assert.equal(calls, 1)
  const view = machine.inspect(id), snapshot = (await machine.export())
  assert.equal(new TextDecoder().decode(snapshot).includes('receiver-only-key'), false)
  await machine.close()
  const restored = await compose(join(dir, 'restored.sqlite'), assembly.bindings, 2, { bundle: snapshot })
  t.after(async () => await restored.close())
  assert.deepEqual(restored.inspect(id), view)
  checkAssembly(restored, assembly)
  assert.deepEqual(await restored.run(id), view.outcome)
  assert.equal(calls, 1)
})

test('two bundle roots select different startup entries on the same machine implementation', async t => {
  const dir = directory(t), path = join(dir, 'assembly.yaml')
  const bindings: Binding[] = ['first', 'second'].map(id => ({ id, version: '1', definition: { name: id, description: id },
    step: () => ({ state: null, consume: [], calls: [], result: { status: 'completed', content: id } }) }))
  const bundles = bindings.map(binding => {
    writeFileSync(path, stringify({ components: [binding.id], entry: binding.id, startup: true, permissions: [], limits }))
    return buildAssembly(path)
  })
  unlinkSync(path)
  for (const [index, bytes] of bundles.entries()) {
    assert.throws(() => loadBundle(bytes, [], {}, noNetwork), /not installed/)
    const assembly = loadBundle(bytes, bindings, {}, noNetwork)
    const machine = await compose(join(dir, `${index}.sqlite`), assembly.bindings, 2)
    try { assert.deepEqual(await machine.run((await startAssembly(machine, assembly, Date.now()))!), { status: 'completed', content: bindings[index]!.id }) }
    finally { await machine.close() }
  }
})

test('CLI builds, runs, exports and restores without access to the assembly source', t => {
  const dir = directory(t), source = join(dir, 'assembly.yaml'), bundle = join(dir, 'startup.bundle')
  const state = join(dir, 'state.sqlite'), exported = join(dir, 'history.bundle'), restored = join(dir, 'restored.sqlite')
  writeFileSync(source, readFileSync('assemblies/text.yaml'))
  const run = (...args: string[]) => {
    const result = spawnSync(process.execPath, ['clients/cli/main.ts', ...args], { encoding: 'utf8', timeout: 10_000 })
    assert.equal(result.status, 0, result.stderr)
    return result.stdout
  }
  run('build', source, bundle)
  unlinkSync(source)
  const completed = JSON.parse(run('run', state, 'One two three', '--bundle', bundle))
  assert.deepEqual(completed.outcome, { status: 'completed', content: 'Words: 3' })
  run('export', state, exported)
  const refused = join(dir, 'refused.bundle')
  const limited = spawnSync(process.execPath, ['clients/cli/main.ts', 'export', state, refused, '--max-bytes', '1'], { encoding: 'utf8', timeout: 10_000 })
  assert.equal(limited.status, 1, limited.stderr)
  assert.match(limited.stderr, /byte limit/)
  assert.equal(existsSync(refused), false)
  const denied = join(dir, 'denied.sqlite')
  const restoreLimit = spawnSync(process.execPath, ['clients/cli/main.ts', 'restore', exported, denied, '--max-values', '1'], { encoding: 'utf8', timeout: 10_000 })
  assert.equal(restoreLimit.status, 1, restoreLimit.stderr)
  assert.equal(existsSync(denied), false)
  run('restore', exported, restored)
  assert.equal(run('inspect', state), run('inspect', restored))
  const rejection = spawnSync(process.execPath, ['clients/cli/main.ts', 'restore', exported, restored], { encoding: 'utf8', timeout: 10_000 })
  assert.equal(rejection.status, 1)
  assert.match(rejection.stderr, /empty storage/)
  const before = readFileSync(bundle)
  const repeated = spawnSync(process.execPath, ['clients/cli/main.ts', 'export', state, bundle], { encoding: 'utf8', timeout: 10_000 })
  assert.equal(repeated.status, 1)
  assert.deepEqual(readFileSync(bundle), before)
})

test('valid bytes with an unsupported root or invalid native definition cannot become an assembly', async () => {
  const installed = await components()
  try {
    const memory = new Memory(), data = memory.put('ordinary data')
    assert.throws(() => loadBundle(exportBundle(memory, data), installed.bindings, {}, noNetwork), /not an assembly/)
    const invalid = memory.put({ source: { definition: { name: 'bad', description: 'Invalid instructions' }, model: { select: { operation: 'generation' } }, tools: [], instructions: '' }, references: [] })
    const composition = memory.put({ implementation: 'composition-v1', routines: [reference(invalid)], exports: [], requirements: [], entry: 'bad' })
    const root = memory.put({ implementation: 'assembly-v1', components: [], composition: reference(composition), entry: 'bad', permissions: [], limits })
    assert.throws(() => loadBundle(exportBundle(memory, root), [], {}, noNetwork), /instructions are empty/)
    const history = await History.open(new MemoryStore(), () => 'wrong-root')
    await assert.rejects(async () => loadBundle((await history.export()), [], {}, noNetwork), /not an assembly/)
    await history.close()
    assert.throws(() => importBundle(new TextEncoder().encode(encode({ version: 1, root, values: [memory.get(root)] }))), /Unresolved/)
  } finally { await installed.close() }
})
