import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { FileStore } from '../adapters/stores/file.ts'
import { History } from '../machine/history/history.ts'
import { Memory, reference } from '../machine/memory/memory.ts'
import { exportBundle } from '../machine/memory/bundle.ts'

// One admitted closure deliberately packs many values into one journal record.
// Keep fixtures for --read comparisons; never open the user's machine file.
const [mode, directory, countText] = process.argv.slice(2)
const counts = [32, 128], payloadBytes = 65_536, timeout = 120_000
class MeasuredStore extends FileStore {
  reads = 0
  transferred = 0
  override async get(...args: Parameters<FileStore['get']>) {
    const values = await super.get(...args)
    this.reads++
    this.transferred += values.reduce<number>((sum, value) => sum + (value === undefined ? 0 : Buffer.byteLength(value)), 0)
    return values
  }
}
if (mode === '--seed' || mode === '--measure') {
  const count = Number(countText)
  assert.ok(directory && counts.includes(count))
  const path = join(directory, `${count}.sqlite`)
  const store = new MeasuredStore(path), history = await History.open(store, () => 'packed-history', { cacheBytes: 0 })
  try {
    if (mode === '--seed') {
      const memory = new Memory()
      const resources = Array.from({ length: count }, (_, index) => reference(memory.put({
        mediaType: 'application/octet-stream', raw: Buffer.alloc(payloadBytes, index).toString('base64'),
      })))
      const root = memory.put({ resources }), bytes = exportBundle(memory, root)
      assert.equal(await history.admit(bytes), root)
      assert.equal(history.revision, 2)
      await writeFile(join(directory, `${count}.json`), JSON.stringify({ root, first: resources[0]!.$ref,
        bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') }))
    } else {
      const expected = JSON.parse(await readFile(join(directory, `${count}.json`), 'utf8')) as {
        root: string; first: string; bytes: number; sha256: string
      }
      const loop = monitorEventLoopDelay({ resolution: 5 })
      loop.enable()
      await delay(10)
      global.gc!()
      const started = performance.now()
      const first = await history.value(expected.first) as { raw: string }
      assert.deepEqual(Buffer.from(first.raw, 'base64'), Buffer.alloc(payloadBytes))
      const firstReadMs = performance.now() - started, firstReadBytes = store.transferred
      const hash = createHash('sha256')
      let bytes = 0
      const exportStarted = performance.now()
      for await (const chunk of history.exportStream(expected.root)) { bytes += chunk.byteLength; hash.update(chunk) }
      const exportMs = performance.now() - exportStarted
      assert.equal(bytes, expected.bytes)
      assert.equal(hash.digest('hex'), expected.sha256)
      assert.equal(history.revision, 2)
      assert.deepEqual(history.cache, { bytes: 0, values: 0 })
      await delay(10)
      loop.disable()
      console.log(JSON.stringify({ count, payloadBytes, databaseBytes: (await stat(path)).size,
        firstReadMs: Math.round(firstReadMs), firstReadBytes, exportMs: Math.round(exportMs),
        reads: store.reads, transferredBytes: store.transferred, eventLoopMaxMs: Math.round(loop.max / 1e6),
        peakRssKiB: process.resourceUsage().maxRSS, bundleBytes: bytes, sha256: expected.sha256 }))
    }
  } finally { await history.close() }
} else {
  assert.ok(mode === undefined || mode === '--read' && directory, 'Expected no arguments or --read <fixture-directory>')
  const root = directory ?? await mkdtemp(join(tmpdir(), 'berry-packed-history-'))
  console.log(JSON.stringify({ directory: root, counts, payloadBytes, heapLimitMiB: 512, timeout }))
  for (const count of counts) for (const phase of mode ? ['--measure'] : ['--seed', '--measure']) {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(process.execPath, ['--expose-gc', '--max-old-space-size=512', fileURLToPath(import.meta.url), phase, root, String(count)],
        { stdio: 'inherit', timeout, killSignal: 'SIGKILL' })
      child.once('error', reject)
      child.once('exit', (code, signal) => code === 0 ? resolve() : reject(new Error(`Packed history ${phase} failed: ${code ?? signal}`)))
    })
  }
}
