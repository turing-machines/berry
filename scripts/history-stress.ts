import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { FileStore } from '../adapters/stores/file.ts'
import { SystemClock } from '../adapters/clock/system.ts'
import { History } from '../machine/history/history.ts'
import { Control } from '../machine/control/control.ts'
import { Bindings } from '../machine/control/bindings.ts'
import type { Binding } from '../machine/control/step.ts'
import { address } from '../machine/memory/value.ts'
import { writeBundle } from '../clients/cli/export.ts'
import { compose } from '../composition/compose.ts'

// Separate processes exclude fixture construction from recovery memory. Reuse
// the exact files with --read to compare implementations without regenerating.
const [mode, directory, countText] = process.argv.slice(2)
const counts = [128, 1280], payloadBytes = 65_536, deadline = 180_000
const allowance = { bytes: 128 * 1024 * 1024, values: 100_000 }
if (mode === '--restore') {
  const count = Number(countText)
  assert.ok(directory && counts.includes(count))
  const expected = JSON.parse(await readFile(join(directory, `${count}.json`), 'utf8')) as { revision: number; views: string }
  const archive = JSON.parse(await readFile(join(directory, `${count}.export.json`), 'utf8')) as { path: string; sha256: string }
  const path = join(await mkdtemp(join(directory, `${count}-restore-`)), 'history.sqlite')
  const started = performance.now()
  const machine = await compose(path, [], 1, { bundle: await readFile(archive.path), bundleLimits: allowance })
  try {
    const restoreMs = performance.now() - started
    assert.equal(machine.revision, expected.revision)
    assert.equal(address(machine.executions), expected.views)
    for (const execution of machine.executions) assert.deepEqual(await machine.run(execution.id), execution.outcome)
    assert.equal(machine.revision, expected.revision, 'Reading completed work must not dispatch or append')
    const hash = createHash('sha256')
    for await (const chunk of machine.exportStream(undefined, allowance)) hash.update(chunk)
    assert.equal(hash.digest('hex'), archive.sha256)
    console.log(JSON.stringify({ phase: 'restore', count, restoreMs: Math.round(restoreMs), peakRssKiB: process.resourceUsage().maxRSS,
      recovery: 'identical bundle and execution projections; no new dispatches or commits' }))
  } finally { await machine.close() }
} else if (mode === '--seed' || mode === '--measure' || mode === '--stream') {
  const count = Number(countText)
  assert.ok(directory && counts.includes(count))
  const path = join(directory, `${count}.sqlite`)
  let effects = 0
  const bindings: readonly Binding[] = [{
    id: 'retain', version: '1', definition: { name: 'retain', description: 'Retain input and record a bounded effect',
      input: { type: 'object', properties: { index: { type: 'number' }, text: { type: 'string' } }, required: ['index', 'text'] }, output: { type: 'number' } },
    step: ({ input, state, results }) => state === null
      ? { state: true, consume: [], calls: [{ target: 'effect', args: (input as { index: number }).index }] }
      : { state: true, consume: results.map(result => result.id), calls: [], result: results[0]!.outcome },
  }, {
    id: 'effect', version: '1', tool: {
      definition: { name: 'effect', description: 'Count an observable effect', input: { type: 'number' }, output: { type: 'number' } },
      async execute(args) { effects++; return { isError: false, content: Number(args) } },
    },
  }]
  const loop = monitorEventLoopDelay({ resolution: 5 })
  loop.enable()
  await delay(10)
  const started = performance.now()
  const history = await History.open(new FileStore(path), () => 'history-stress')
  const opened = performance.now()
  const control = (await Control.open(history, new Bindings(bindings), new SystemClock(), 1))
  const replayed = performance.now()
  try {
    if (mode === '--seed') {
      for (let index = 0; index < count; index++) {
        const input = { index, text: `${index}:` + 'retained document '.repeat(Math.ceil(payloadBytes / 18)).slice(0, payloadBytes) }
        const id = await control.start('retain', input, ['effect'], { calls: 1, steps: 2, concurrency: 1, deadline: Date.now() + deadline }, `input-${index}`)
        assert.deepEqual(await control.run(id), { status: 'completed', content: index })
      }
      assert.equal(effects, count)
      await writeFile(join(directory, `${count}.json`), JSON.stringify({ revision: history.revision, views: address(control.executions) }))
      console.log(JSON.stringify({ phase: 'seed', count, payloadBytes, elapsedMs: Math.round(performance.now() - started) }))
    } else {
      const expected = JSON.parse(await readFile(join(directory, `${count}.json`), 'utf8')) as { revision: number; views: string }
      assert.equal(history.revision, expected.revision)
      assert.equal(address(control.executions), expected.views)
      await control.pump()
      assert.equal(effects, 0, 'Recovery must not repeat an effect')
      global.gc!()
      const retained = process.memoryUsage()
      const beforeExport = performance.now()
      let exported: { bytes: number; sha256: string; path?: string } | { error: string }
      try {
        if (mode === '--stream') {
          const hash = createHash('sha256')
          let bytes = 0
          const chunks = control.exportStream(undefined, allowance)
          async function* observed() {
            for await (const chunk of chunks) { bytes += chunk.byteLength; hash.update(chunk); yield chunk }
          }
          const path = join(await mkdtemp(join(directory, `${count}-export-`)), 'history.bundle')
          await writeBundle(path, observed(), AbortSignal.timeout(deadline))
          exported = { bytes, sha256: hash.digest('hex'), path }
          await writeFile(join(directory, `${count}.export.json`), JSON.stringify(exported))
        } else {
          const bytes = (await control.export())
          exported = { bytes: bytes.byteLength, sha256: createHash('sha256').update(bytes).digest('hex') }
        }
      } catch (error) { exported = { error: (error as Error).message } }
      const afterExport = process.memoryUsage(), exportMs = performance.now() - beforeExport
      await delay(10)
      console.log(JSON.stringify({ phase: mode.slice(2), runtime: process.version, count, payloadBytes,
        databaseBytes: (await stat(path)).size, commits: history.revision,
        openMs: Math.round(opened - started), replayMs: Math.round(replayed - opened), exportMs: Math.round(exportMs),
        retained, afterExport, peakRssKiB: process.resourceUsage().maxRSS,
        eventLoopMaxMs: Math.round(loop.max / 1e6), exported, recovery: 'identical execution projections; zero repeated effects' }))
      if (mode === '--stream') assert.ok(!('error' in exported), JSON.stringify(exported))
      else if (count === counts[0]) assert.ok(!('error' in exported), JSON.stringify(exported))
      else assert.deepEqual(exported, { error: 'Bundle byte limit exceeded' })
    }
  } finally { loop.disable(); await control.close() }
} else {
  assert.ok(mode === undefined || mode === '--read' && directory, 'Expected no arguments or --read <fixture-directory>')
  const root = directory ?? await mkdtemp(join(tmpdir(), 'berry-history-stress-'))
  console.log(JSON.stringify({ directory: root, counts, heapLimitMiB: 512, phaseTimeoutMs: deadline }))
  for (const count of counts) for (const phase of mode ? ['--measure', '--stream', '--restore'] : ['--seed', '--measure', '--stream', '--restore']) {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, ['--max-old-space-size=512', '--expose-gc', fileURLToPath(import.meta.url), phase, root, String(count)],
        { stdio: 'inherit', timeout: deadline, killSignal: 'SIGKILL' })
      child.on('error', reject)
      child.on('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`History ${phase} failed: ${code ?? signal}`)))
    })
  }
}
