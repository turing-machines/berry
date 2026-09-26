import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, readFileSync, unlinkSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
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

test('history exports the latest closed prefix, restores its identity, and never publishes failed content', () => {
  const store = new FaultStore(), history = new History(store, () => 'bundle-history')
  const leaf = 'retained', parent = { dependency: reference(address(leaf)) }
  history.commit(1, [{ type: 'first' }], [parent, leaf])
  const snapshot = history.export()
  const imported = importBundle(snapshot)
  assert.equal(imported.root, address(history.commits.at(-1)!))
  assert.deepEqual(imported.memory.get(address(parent)), parent)
  const origin = address(history.commits[0]!)
  assert.equal(importBundle(exportBundle(imported.memory, origin)).memory.size, 1)
  history.commit(2, [{ type: 'second' }], ['later private content'])
  assert.equal(imported.memory.has(address('later private content')), false)
  const restored = new History(new MemoryStore(), () => { throw new Error('Must preserve identity') }, snapshot)
  assert.equal(restored.machineId, history.machineId)
  assert.equal(restored.revision, 2)
  assert.deepEqual(restored.export(), snapshot)
  restored.commit(2, [{ type: 'continued' }])
  restored.reset(restored.generation)
  const reset = new History(new MemoryStore(), () => 'unused', restored.export())
  assert.equal(reset.generation, 3)
  assert.equal(reset.machineId, history.machineId)
  assert.equal(importBundle(reset.export()).memory.size, 1)
  reset.commit(reset.revision, [{ type: 'after reset' }])
  assert.throws(() => reset.value(address(leaf)), /Unknown/)
  reset.close()
  store.failAt = history.revision
  assert.throws(() => history.commit(history.revision, [{}], ['uncommitted']), /failure/)
  assert.throws(() => history.value(address('uncommitted')), /Unknown/)
  assert.throws(() => history.export(), /unavailable/)
  history.close()
  restored.close()
})

test('invalid restoration leaves storage empty; an existing history cannot be overwritten', t => {
  const dir = directory(t), path = join(dir, 'state.sqlite')
  const memory = new Memory()
  const origin = memory.put({ version: 1, machineId: 'import-test', sequence: 0, previous: null, events: [], values: [] })
  const invalid = memory.put({ version: 1, machineId: 'import-test', sequence: 2, previous: reference(origin), events: [{}], values: [] })
  assert.throws(() => new History(new FileStore(path), () => 'unused', exportBundle(memory, invalid)), /Corrupt/)
  const empty = new FileStore(path)
  assert.deepEqual([...empty.read()], [])
  empty.close()
  const history = new History(new FileStore(path), () => 'existing')
  const snapshot = history.export()
  history.close()
  assert.throws(() => new History(new FileStore(path), () => 'unused', snapshot), /empty storage/)
  const reopened = new History(new FileStore(path), () => 'unused')
  assert.deepEqual(reopened.export(), snapshot)
  reopened.close()
  const malformed = memory.put({ version: 1, machineId: 'import-test', sequence: 1,
    previous: reference(origin), events: [{ type: 'unknown-event' }], values: [] })
  const destination = join(dir, 'invalid-machine.sqlite')
  assert.throws(() => compose(destination, [], 1, { bundle: exportBundle(memory, malformed) }))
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
  const first = setup(bindings)
  const id = first.control.start('main', undefined, ['echo'], executionLimits)
  first.control.pump()
  assert.equal(effects, 1)
  const view = first.control.view(id), snapshot = first.history.export()
  first.control.close()
  const history = new History(new MemoryStore(), () => 'unused', snapshot)
  const restored = new Control(history, new Bindings(bindings), new TestClock(), 1)
  try {
    assert.deepEqual(restored.view(id), view)
    await restored.run(id)
    assert.equal(restored.view(id).calls[0]!.outcome?.status, 'unknown')
    assert.equal(effects, 1)
  } finally { restored.close() }
})

test('SQLite restoration is atomic even if a later record insertion fails', t => {
  const dir = directory(t), path = join(dir, 'atomic.sqlite'), store = new FileStore(path)
  assert.throws(() => store.initialize([{ sequence: 0, record: 'first' },
    { sequence: 1, record: null as unknown as string }]))
  assert.deepEqual([...store.read()], [])
  store.initialize([{ sequence: 8, record: 'restored generation' }])
  assert.throws(() => store.initialize([{ sequence: 0, record: 'replacement' }]), /empty storage/)
  assert.deepEqual([...store.read()], ['restored generation'])
  store.close()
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
  const path = join(dir, 'machine.sqlite'), machine = compose(path, assembly.bindings, 2)
  const id = startAssembly(machine, assembly, Date.now())!
  assert.deepEqual(await machine.run(id), { status: 'completed', content: 'Hello from the bundle' })
  assert.equal(calls, 1)
  const view = machine.inspect(id), snapshot = machine.export()
  assert.equal(new TextDecoder().decode(snapshot).includes('receiver-only-key'), false)
  machine.close()
  const restored = compose(join(dir, 'restored.sqlite'), assembly.bindings, 2, { bundle: snapshot })
  t.after(() => restored.close())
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
    const machine = compose(join(dir, `${index}.sqlite`), assembly.bindings, 2)
    try { assert.deepEqual(await machine.run(startAssembly(machine, assembly, Date.now())!), { status: 'completed', content: bindings[index]!.id }) }
    finally { machine.close() }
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
    const history = new History(new MemoryStore(), () => 'wrong-root')
    assert.throws(() => loadBundle(history.export(), [], {}, noNetwork), /not an assembly/)
    history.close()
    assert.throws(() => importBundle(new TextEncoder().encode(encode({ version: 1, root, values: [memory.get(root)] }))), /Unresolved/)
  } finally { await installed.close() }
})
