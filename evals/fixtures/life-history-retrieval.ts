import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {performance} from 'node:perf_hooks'
import {MemoryStore} from '../../adapters/stores/memory.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {History} from '../../machine/history/history.ts'
import {State} from '../../machine/history/state.ts'
import {Control} from '../../machine/control/control.ts'
import {Bindings} from '../../machine/control/bindings.ts'
import type {Binding} from '../../machine/control/step.ts'
import {Machine} from '../../machine/machine.ts'
import {HistorySearch, type HistorySearchCursor} from '../../machine/history-search.ts'
import type {Json} from '../../machine/memory/value.ts'
import {lifeHistory, lifeSources} from './life-history.ts'
import {lifeCases} from './life-history-cases.ts'

const source: Binding = {id: 'notes', version: '1', definition: {name: 'notes', description: 'Public fictional notes'},
  port: {input: true, output: true, limits: {messages: 128, bytes: 1048576, pending: 128}},
  step: ({state}) => ({state, consume: [], calls: [], wait: true})}
const permitted = async (source: {history: Record<string, Json>}) => source.history

export async function lifeRetrieval(signal: AbortSignal) {
  const records = lifeHistory(), clock = new SystemClock(), started = performance.now()
  const open = async (store: MemoryStore) => {
    const history = await History.open(store, () => 'life-history-evaluation')
    const control = await Control.open(history, new Bindings([source]), clock, 4)
    const machine = new Machine(control, undefined, new State(history)), search = new HistorySearch(machine, clock)
    return {store, machine, search, close: async () => {await search.close(); await machine.close()}}
  }
  let f = await open(new MemoryStore())
  try {
    const instances = new Map<string, string>(), positions = new Map<string, string>()
    for (const source of lifeSources) instances.set(source.id, await f.machine.start('notes', null, [], {calls: 8, steps: 2048, concurrency: 1, deadline: Date.now() + 120000}))
    // Interleave sources, then append the last note to each after startup catchup.
    const send = async (position: number) => {
      for (const source of lifeSources) {
        signal.throwIfAborted()
        const record = records.filter(item => item.source === source.id)[position]!, instance = instances.get(source.id)!
        await f.machine.send(instance, {id: record.id, content: record.text})
        positions.set(instance + ':' + position, record.id)
      }
    }
    for (let position = 0; position < 39; position++) await send(position)
    f.search.open()
    const settle = async () => {
      const deadline = Date.now() + 60000
      do {
        signal.throwIfAborted()
        if (!f.search.status.running) return
        assert.ok(Date.now() < deadline, 'Automatic projection did not settle')
        await delay(10, undefined, {signal})
      } while (true)
    }
    await settle()
    await send(39); await settle()
    const indexedMs = performance.now() - started
    const rows: string[] = []
    for (;;) {
      const page = f.machine.state!.keys('machine.history-search.rows', '', rows.at(-1) ?? '', 256)
      rows.push(...page)
      if (page.length < 256) break
    }
    assert.equal(rows.length, 1000, 'All one thousand original notes must be automatically projected')
    const originals = new Set(records.map(item => item.text)), projected = new Set<string>()
    for (const key of rows) {
      const row = (await f.machine.state!.get('machine.history-search.rows', key)).value as any
      for (const span of row.items) {assert.ok(originals.has(span.text)); projected.add(span.text)}
    }
    assert.equal(projected.size, 1000)
    const query = async (text: string, denied?: string) => {
      let cursor: HistorySearchCursor | undefined, scanned = 0, pages = 0
      const hits: {id: string; rank: number; page: number}[] = []
      do {
        const result = await f.search.search(text, 16, async source => source.history.execution === denied ? undefined : source.history, signal, cursor)
        assert.equal(result.coverage.pending, false)
        scanned += result.coverage.scanned; pages++
        result.hits.forEach((hit, index) => {
          const locator = hit.metadata.source as any
          const id = positions.get(locator.history.execution + ':' + locator.position)
          assert.ok(id); assert.equal(hit.text, records.find(item => item.id === id)!.text)
          hits.push({id, rank: index + 1, page: pages})
        })
        cursor = result.cursor ?? undefined
        assert.ok(pages <= 4)
      } while (cursor)
      return {hits, scanned, pages}
    }
    const queries = []
    for (const item of lifeCases) {
      const result = await query(item.question)
      assert.equal(result.scanned, 1000); assert.equal(result.pages, 2)
      const retrieved = new Set(result.hits.map(hit => hit.id))
      queries.push({id: item.id, group: item.group, ...result, relevant: item.relevant,
        recall: item.relevant.filter(id => retrieved.has(id)).length / item.relevant.length})
    }
    // All sources and all four periods participate in exact-original probes.
    const probes = records.filter((_, index) => index % 10 === 0)
    for (const record of probes) assert.ok((await query(record.text)).hits.some(hit => hit.id === record.id), record.id)
    const hidden = await query('Porto Casa Lume PL-4821', instances.get('travel'))
    assert.equal(hidden.scanned, 960); assert.ok(hidden.hits.every(hit => !records.find(record => record.id === hit.id)?.source.includes('travel')))
    const page = await f.search.search('review', 16, permitted, signal)
    assert.ok(page.cursor)
    // A real append changes the prefix and must explicitly invalidate paging.
    const instance = instances.get('reflection')!
    await f.machine.send(instance, {id: 'incremental', content: '2026-10-01 — New original: orchid followup after the thousand-note archive.'})
    await settle()
    await assert.rejects(() => f.search.search('review', 16, permitted, signal, page.cursor!), /index changed/)
    const incremental = await f.search.search('orchid followup', 16, permitted, signal)
    let incrementalFound = incremental.hits.some(hit => hit.text.includes('orchid'))
    if (incremental.cursor) incrementalFound ||= (await f.search.search('orchid followup', 16, permitted, signal, incremental.cursor)).hits.some(hit => hit.text.includes('orchid'))
    assert.ok(incrementalFound)
    await f.search.close()
    const retained = await Array.fromAsync(f.store.read()), revision = f.machine.revision
    await f.machine.close(); f = await open(new MemoryStore(retained))
    let originalReads = 0
    const originalsRefs = new Set([...instances.values()].flatMap(id => f.machine.queries.messageReferences(id, 0, undefined, 32).records.map(item => item.record.content)))
    const read = f.machine.value.bind(f.machine)
    f.machine.value = async ref => {if (originalsRefs.has(ref)) originalReads++; return read(ref)}
    f.search.open(); await settle()
    assert.equal(f.machine.revision, revision); assert.equal(originalReads, 0)
    const restored = await f.search.search('PL-4821', 16, permitted, signal)
    let restoredFound = restored.hits.some(hit => hit.text.includes('PL-4821'))
    if (restored.cursor) restoredFound ||= (await f.search.search('PL-4821', 16, permitted, signal, restored.cursor)).hits.some(hit => hit.text.includes('PL-4821'))
    assert.ok(restoredFound)
    return {records: records.length, sources: lifeSources.length, exactProbes: probes.length, indexedMs,
      durationMs: performance.now() - started, automatic: true, publicationCalls: 0, restartOriginalReads: 0,
      deniedSourceExcluded: true, staleCursorRefused: true, incremental: true, queries,
      meanRecall: queries.reduce((sum, item) => sum + item.recall, 0) / queries.length,
      completeQuestions: queries.filter(item => item.recall === 1).length}
  } finally {await f.close()}
}
