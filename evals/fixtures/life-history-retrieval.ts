import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {performance} from 'node:perf_hooks'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {FileStore} from '../../adapters/stores/file.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {History} from '../../machine/history/history.ts'
import {State} from '../../machine/history/state.ts'
import {Control} from '../../machine/control/control.ts'
import {Bindings} from '../../machine/control/bindings.ts'
import type {Binding} from '../../machine/control/step.ts'
import {Machine} from '../../machine/machine.ts'
import {HistorySearch} from '../../machine/history-search.ts'
import {historySourceKey} from '../../machine/history-projection.ts'
import type {Json} from '../../machine/memory/value.ts'
import {largeLifeHistory as lifeHistory, largeLifeSources as lifeSources, largeLifeCases as lifeCases} from './life-history-large.ts'

const source: Binding = {id: 'notes', version: '1', definition: {name: 'notes', description: 'Public fictional notes'},
  port: {input: true, output: true, limits: {messages: 128, bytes: 1048576, pending: 128}},
  step: ({state}) => ({state, consume: [], calls: [], wait: true})}
const permitted = async (source: {history: Record<string, Json>}) => source.history

export async function lifeRetrieval(signal: AbortSignal, progress: (event: Record<string, string | number>) => void = () => {}) {
  const records = lifeHistory(), clock = new SystemClock(), started = performance.now()
  const directory = await mkdtemp(join(tmpdir(), 'berry-life-history-')), path = join(directory, 'history.sqlite')
  const byId = new Map(records.map(record => [record.id, record]))
  const groups = new Map(lifeSources.map(source => [source.id, records.filter(record => record.source === source.id)]))
  const open = async () => {
    const store = new FileStore(path)
    const history = await History.open(store, () => 'life-history-evaluation')
    const control = await Control.open(history, new Bindings([source]), clock, 4)
    const machine = new Machine(control, undefined, new State(history)), search = new HistorySearch(machine, clock)
    return {store, machine, search, close: async () => {await search.close(); await machine.close()}}
  }
  let f = await open()
  try {
    const instances = new Map<string, string>(), positions = new Map<string, string>()
    for (const source of lifeSources) instances.set(source.id, await f.machine.start('notes', null, [], {calls: 8, steps: 2048, concurrency: 1, deadline: Date.now() + 600000}))
    // Interleave sources, then append the last note to each after startup catchup.
    const send = async (position: number) => {
      for (const source of lifeSources) {
        signal.throwIfAborted()
        const record = groups.get(source.id)![position], instance = instances.get(source.id)!
        if (!record || position >= groups.get(source.id)!.length - 1) continue
        await f.machine.send(instance, {id: record.id, content: record.text})
        positions.set(instance + ':' + position, record.id)
      }
    }
    for (let position = 0; position < 119; position++) await send(position)
    progress({phase: 'seeded', records: 9900, elapsedMs: performance.now() - started})
    f.search.open()
    const settle = async () => {
      const deadline = Date.now() + 300000
      let nextReport = Date.now() + 10000
      do {
        signal.throwIfAborted()
        if (!f.search.status.running) return
        if (Date.now() >= nextReport || Date.now() >= deadline) {
          let indexed = 0
          for (const id of instances.values()) indexed += Number(((await f.machine.state!.get('machine.history-search.sources', historySourceKey('berry', id))).value as any)?.rows ?? 0)
          progress({phase: 'indexing', indexed, elapsedMs: performance.now() - started, rss: process.memoryUsage().rss})
          nextReport = Date.now() + 10000
        }
        assert.ok(Date.now() < deadline, 'Automatic projection did not settle; inspect retained progress')
        await delay(10, undefined, {signal})
      } while (true)
    }
    await settle()
    for (const source of lifeSources) {
      const group = groups.get(source.id)!, record = group.at(-1)!, instance = instances.get(source.id)!
      await f.machine.send(instance, {id: record.id, content: record.text})
      positions.set(instance + ':' + (group.length - 1), record.id)
    }
    await settle()
    const indexedMs = performance.now() - started
    progress({phase: 'indexed', records: 10000, elapsedMs: indexedMs, rss: process.memoryUsage().rss})
    const rows: string[] = []
    for (;;) {
      const page = f.machine.state!.keys('machine.history-search.rows', '', rows.at(-1) ?? '', 256)
      rows.push(...page)
      if (page.length < 256) break
    }
    assert.equal(rows.length, 10000, 'All ten thousand original notes must be automatically projected')
    const originals = new Set(records.map(item => item.text)), projected = new Set<string>()
    for (const key of rows) {
      const row = (await f.machine.state!.get('machine.history-search.rows', key)).value as any
      for (const span of row.items) {assert.ok(originals.has(span.text)); projected.add(span.text)}
    }
    assert.equal(projected.size, 10000)
    const queryTimes: number[] = []
    let projectionReads = 0
    const stateGet = f.machine.state!.get.bind(f.machine.state!)
    f.machine.state!.get = async (...args) => {if (args[0] === 'machine.history-search.rows') projectionReads++; return stateGet(...args)}
    const cacheBeforeQueries = f.search.cache
    const query = async (text: string, denied: ReadonlySet<string> = new Set()) => {
      const began = performance.now()
      const hits: {id: string; rank: number; page: number}[] = []
        const result = await f.search.search(text, 16, async source => denied.has(String(source.history.execution)) ? undefined : source.history, signal)
        assert.equal(result.coverage.pending, false); assert.equal(result.coverage.complete, true)
        result.hits.forEach((hit, index) => {
          const locator = hit.metadata.source as any
          const id = positions.get(locator.history.execution + ':' + locator.position)
          assert.ok(id); assert.equal(hit.text, byId.get(id)!.text)
          hits.push({id, rank: index + 1, page: 1})
        })
      queryTimes.push(performance.now() - began)
      return {hits, scanned: result.coverage.scanned, pages: 1}
    }
    const queries = []
    for (const item of lifeCases) {
      const result = await query(item.question)
      assert.equal(result.scanned, 10000); assert.equal(result.pages, 1)
      const retrieved = new Set(result.hits.map(hit => hit.id))
      queries.push({id: item.id, group: item.group, ...result, relevant: item.relevant,
        recall: item.relevant.filter(id => retrieved.has(id)).length / item.relevant.length})
      if (queries.length === 1 || queries.length % 10 === 0) progress({phase: 'query', completed: queries.length, id: item.id,
        queryMs: queryTimes.at(-1)!, elapsedMs: performance.now() - started})
    }
    // One exact-original probe from each of the one hundred conversations.
    const probes = lifeSources.map(source => groups.get(source.id)![Math.floor(groups.get(source.id)!.length / 2)]!)
    for (const record of probes) assert.ok((await query(record.text)).hits.some(hit => hit.id === record.id), record.id)
    const queryProjectionReads = projectionReads
    assert.equal(queryProjectionReads, 0, 'The default parsed cache must avoid projection IO for this measured corpus')
    const denied = new Set(lifeSources.filter(source => source.base === 'travel').map(source => instances.get(source.id)!))
    const hidden = await query('Porto Casa Lume PL-4821', denied)
    assert.equal(hidden.scanned, 9600); assert.ok(hidden.hits.every(hit => !byId.get(hit.id)?.source.startsWith('travel')))
    const page = await f.search.search('cycle', 16, permitted, signal)
    assert.ok(page.cursor)
    // Append preserves the cursor's observed prefix and discloses newer history.
    const instance = instances.get('reflection')!
    await f.machine.send(instance, {id: 'incremental', content: '2026-10-01 — New original: orchid followup after the thousand-note archive.'})
    await settle()
    const continued = await f.search.search(undefined, 16, permitted, signal, page.cursor!)
    assert.equal(continued.coverage.newer, true)
    assert.ok(continued.hits.every(hit => !page.hits.some(first => JSON.stringify(first.metadata.source) === JSON.stringify(hit.metadata.source))))
    await assert.rejects(() => f.search.search('another query', 16, permitted, signal, page.cursor!), /another query/)
    const incremental = await f.search.search('orchid followup', 16, permitted, signal)
    assert.ok(incremental.hits.some(hit => hit.text.includes('orchid')))
    await f.search.close()
    const revision = f.machine.revision
    await f.machine.close(); f = await open()
    let originalReads = 0
    const originalsRefs = new Set<string>()
    for (const id of instances.values()) {
      let after = 0
      for (;;) {
        const page = f.machine.queries.messageReferences(id, after, undefined, 32)
        for (const record of page.records) originalsRefs.add(record.record.content)
        if (!page.more) break
        after = page.cursor
      }
    }
    const read = f.machine.value.bind(f.machine)
    f.machine.value = async ref => {if (originalsRefs.has(ref)) originalReads++; return read(ref)}
    const restartBegan = performance.now()
    f.search.open(); await settle()
    const restartCatchupMs = performance.now() - restartBegan
    assert.equal(f.machine.revision, revision); assert.equal(originalReads, 0)
    const restoredBegan = performance.now()
    const restored = await f.search.search('PL-4821', 16, permitted, signal)
    const firstAfterRestartMs = performance.now() - restoredBegan
    assert.ok(restored.hits.some(hit => hit.text.includes('PL-4821')))
    return {records: records.length, sources: lifeSources.length, exactProbes: probes.length, indexedMs,
      durationMs: performance.now() - started, automatic: true, publicationCalls: 0, restartOriginalReads: 0,
      deniedSourceExcluded: true, changedQueryRefused: true, stableAppendPaging: true, incremental: true, queries,
      ranking: 'global-top-16', queryProjectionReads, cacheBeforeQueries, restartCatchupMs, firstAfterRestartMs,
      queryMs: {minimum: Math.min(...queryTimes), maximum: Math.max(...queryTimes), mean: queryTimes.reduce((sum, value) => sum + value, 0) / queryTimes.length,
        p50: [...queryTimes].sort((a, b) => a - b)[Math.ceil(queryTimes.length * .5) - 1]!,
        p95: [...queryTimes].sort((a, b) => a - b)[Math.ceil(queryTimes.length * .95) - 1]!,
        p99: [...queryTimes].sort((a, b) => a - b)[Math.ceil(queryTimes.length * .99) - 1]!},
      meanRecall: queries.reduce((sum, item) => sum + item.recall, 0) / queries.length,
      completeQuestions: queries.filter(item => item.recall === 1).length}
  } finally {await f.close(); await rm(directory, {recursive: true, force: true})}
}
