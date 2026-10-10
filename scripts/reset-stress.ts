import assert from 'node:assert/strict'
import {mkdtemp, mkdir, copyFile, stat, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {performance, monitorEventLoopDelay} from 'node:perf_hooks'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {address} from '../machine/memory/value.ts'
import {Machine} from '../machine/machine.ts'
import {Control} from '../machine/control/control.ts'
import {Bindings} from '../machine/control/bindings.ts'
import {SystemClock} from '../adapters/clock/system.ts'

// Disposable profiles only. Run through npm run workload; no providers or user
// machine paths. A saved seed permits before/after runs over identical bytes.
const [output = join(tmpdir(), 'berry-reset-stress'), implementation] = process.argv.slice(2)
const {Reset, retainMachineSetup} = await import(implementation ? pathToFileURL(resolve(implementation)).href : '../composition/reset.ts') as typeof import('../composition/reset.ts')
await mkdir(output, {recursive: true})
for (const [name, count, bytes] of [['small', 256, 65536], ['large', 2048, 65536], ['many', 10000, 256]] as const) {
  const seed = join(output, name + '.sqlite')
  try {await stat(seed)} catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    const memory = new MemoryStore(), history = await History.open(memory, () => 'reset-stress')
    await new State(history).set('machine.permissions', 'grants', 0, ['fixture:retained'])
    await new State(history).set('machine.components', 'removed', 0, null)
    for (let index = 0; index < count; index++) await history.commit(history.revision, [{type: 'fixture.message', index}],
      [{index, text: 'discarded-history:'.repeat(Math.ceil(bytes / 18)).slice(0, bytes)}])
    const records = await Array.fromAsync(memory.read()), store = new FileStore(seed)
    try {await store.initialize(records.map((record, sequence) => ({sequence, record})))} finally {await store.close(); await history.close()}
  }
  for (const mode of ['live', 'recovery', 'offline'] as const) {
  const directory = await mkdtemp(join(output, name + '-')), file = join(directory, 'machine.sqlite')
  await copyFile(seed, file)
  await mkdir(join(directory, 'workspace')); await writeFile(join(directory, 'workspace', 'discard.txt'), 'discard')
  const loaded = mode === 'live' ? await History.open(new FileStore(file), () => assert.fail()) : undefined
  const machine = loaded ? new Machine(await Control.open(loaded, new Bindings([]), new SystemClock(), 256), undefined, new State(loaded)) : undefined
  global.gc?.() // Exclude seed construction and normal startup from the measured reset.
  const loop = monitorEventLoopDelay({resolution: 5}); loop.enable()
  const phases: {phase: string; ms: number}[] = [], started = performance.now()
  const reset = new Reset(directory, retainMachineSetup, phase => phases.push({phase, ms: Math.round(performance.now() - started)}))
  if (mode === 'recovery') await writeFile(join(directory, 'reset-pending.json'), JSON.stringify({machineId: 'reset-stress', generation: 0,
    retained: {generation: count + 3, entries: [
      {namespace: 'machine.permissions', key: 'grants', value: ['fixture:retained']},
      {namespace: 'machine.components', key: 'removed', value: null}], values: []}}))
  else reset.request('reset-stress', 0)
  if (machine) await machine.close(() => reset.capture(machine))
  await reset.complete()
  const resetMs = performance.now() - started, reopenedAt = performance.now()
  const history = await History.open(new FileStore(file), () => assert.fail('Identity must survive'))
  try {
    assert.equal(history.machineId, 'reset-stress'); assert.equal(history.generation, count + 3)
    assert.deepEqual((await new State(history).get('machine.permissions', 'grants')).value, ['fixture:retained'])
    assert.equal((await new State(history).get('machine.components', 'removed')).value, null)
    assert.equal(history.has(address({index: 0, text: 'discarded-history:'.repeat(Math.ceil(bytes / 18)).slice(0, bytes)})), false)
    assert.equal(reset.pending, false)
    assert.ok((await stat(file)).size < 65536)
    console.log(JSON.stringify({name, mode, count, payloadBytes: bytes, inputBytes: (await stat(seed)).size, phases,
      resetMs: Math.round(resetMs), reopenMs: Math.round(performance.now() - reopenedAt),
      eventLoopMaxMs: Math.round(loop.max / 1e6), peakRssKiB: process.resourceUsage().maxRSS,
      correctness: 'identity, monotonic generation, exact grants, removal tombstone, erased content, reclaimed pages'}))
  } finally {loop.disable(); await history.close(); await rm(directory, {recursive: true})}
  }
}
