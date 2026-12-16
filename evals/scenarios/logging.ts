import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {NodeLogging} from '../../adapters/log/node.ts'
import {SQLiteStore} from '../../adapters/storage/sqlite.ts'
import {History} from '../../runtime/history/history.ts'
import {State} from '../../runtime/history/state.ts'
import {parseLog} from '../../utils/log.ts'

type Sample = {level: string; repetition: number; workMs: number; drainMs: number; cpuUserMs: number; cpuSystemMs: number;
  rssBytes: number; count: number; digest: string; records: number; dropped: number; outputFailures: number; drained: boolean}

export default scenario({id: 'logging-overhead', version: '1', boundary: 'api', modelMode: 'none', timeoutMs: 120000,
  evidenceBytes: 33554432,
  description: 'Interleaved off/info/debug observations of identical SQLite work, bounded output, private payload exclusion and original History equality.',
  async run(context) {
    const samples: Sample[] = []
    // Reversing the order limits a simple warm-cache/order bias. This remains
    // a finite local experiment, not a controlled production throughput claim.
    for (let repetition = 0; repetition < 5; repetition++) {
      for (const level of repetition % 2 ? ['debug', 'info', 'off'] : ['off', 'info', 'debug']) {
        context.signal.throwIfAborted()
        const name = `${repetition}-${level}`, path = join(context.directory, `${name}.jsonl`)
        const logging = new NodeLogging({service: 'logging-evaluation', level, file: path})
        let store: SQLiteStore | undefined
        try {
          store = await SQLiteStore.open(join(context.directory, `${name}.sqlite`),
            {entries: 256, valueBytes: 4096, pending: 8, timeoutMs: 5000})
          const history = new History('logging-evaluation', store, store.limits, logging.log)
          const state = new State(history, 'samples')
          const cpu = process.cpuUsage(), start = performance.now()
          for (let index = 0; index < 256; index++) {
            context.signal.throwIfAborted()
            const value = {index, sentinel: 'private-logging-evaluation-payload'}
            const key = String(index)
            await state.write({request: key, expected: index, changes: [{key, version: 0, value}]})
            assert.deepEqual((await state.read([key])).entries[0]?.value, value)
          }
          const workMs = performance.now() - start, used = process.cpuUsage(cpu)
          const listed = await state.list(null, 256)
          const facts = listed.entries
          assert.equal(facts.length, 256)
          assert.equal(listed.next, null)
          const digest = createHash('sha256').update(JSON.stringify(facts)).digest('hex')
          const drain = performance.now(), drained = await logging.close(), drainMs = performance.now() - drain
          const text = await readFile(path, 'utf8').catch(error => {if (error.code !== 'ENOENT' || level !== 'off') throw error; return ''})
          assert.equal(text.includes('private-logging-evaluation-payload'), false)
          const records = text.trim() ? text.trimEnd().split('\n').map(line => {const record = parseLog(line); assert.ok(record); return record}) : []
          assert.equal(records.filter(record => record.name === 'history.commit').length, level === 'debug' ? facts.length : 0)
          const output = records.filter(record => record.name === 'logging.output' && record.attributes.operation === 'file').at(-1)
          samples.push({level, repetition, workMs, drainMs, cpuUserMs: used.user / 1000, cpuSystemMs: used.system / 1000,
            rssBytes: process.memoryUsage().rss, count: facts.length, digest, records: records.length,
            dropped: Number(output?.attributes.dropped ?? 0), outputFailures: Number(output?.attributes.failures ?? 0), drained})
          if (text) await context.evidence.text('logs/' + name, text)
        } finally {try {await store?.close()} finally {await logging.close()}}
      }
    }
    await context.evidence.json('samples', samples)
  },
  graders: [{id: 'logging-preservation', version: '1', required: true, async assess(evidence) {
    const samples = await evidence.json<Sample[]>('samples')
    assert.equal(samples.length, 15)
    assert.equal(new Set(samples.map(sample => sample.digest)).size, 1, 'All original SQLite records must remain identical')
    assert.ok(samples.every(sample => sample.drained && sample.count === 256 && sample.dropped === 0 && sample.outputFailures === 0))
    assert.ok(samples.filter(sample => sample.level === 'off').every(sample => sample.records === 0))
    assert.ok(samples.filter(sample => sample.level !== 'off').every(sample => sample.records > 0))
    const median = (items: number[]) => items.toSorted((a, b) => a - b)[Math.floor(items.length / 2)]!
    const metrics = Object.fromEntries(['off', 'info', 'debug'].flatMap(level => {
      const values = samples.filter(sample => sample.level === level)
      return [['workMedianMs.' + level, median(values.map(sample => sample.workMs))],
        ['drainMedianMs.' + level, median(values.map(sample => sample.drainMs))],
        ['cpuMedianMs.' + level, median(values.map(sample => sample.cpuUserMs + sample.cpuSystemMs))]]
    }))
    return {status: 'pass', explanation: 'Five interleaved samples per level preserve the same 256-write/read SQLite History with no sampled sink loss. Latency/CPU are observations of this local workload; scheduling, cache, final unsampled output and shared host contention limit inference.',
      evidence: ['samples', ...evidence.index.entries.filter(entry => entry.name.startsWith('logs/')).map(entry => entry.name)], metrics}
  }}],
})
