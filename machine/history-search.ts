import type {Machine} from './machine.ts'
import type {Clock} from './control/clock.ts'
import {address, type Json} from './memory/value.ts'
import {reference, type Reference} from './memory/reference.ts'
import type {HistorySource} from './history-source.ts'
import {historySourceKey, projectHistory, type HistorySpan} from './history-projection.ts'
import {readHistoryValue} from './history-read.ts'
import {describeExecution} from './agents.ts'
import {lexicalScores} from './retrieval.ts'

const heads = 'machine.history-search.sources', rows = 'machine.history-search.rows', scans = 'machine.history-search.scans'
type Source = {kind: 'berry' | 'native'; identity: string; history: Record<string, Json>; title: string; cwd?: string;
  after: number; progress: number; rows: number; epoch: string; complete: boolean; observed: number;
  transcript?: Reference; stamp?: string; seen?: string; error?: string; due?: number}
type Row = {epoch: string; items: readonly HistorySpan[]}
type Scan = {epoch: string; cursor?: Reference; items: {session: Reference; cwd: string; title?: string; updatedAt?: string}[];
  next?: Reference; complete: boolean; due: number; error?: string}
export type HistorySearchCursor = {source: string; row: number; query: string; generation: number; revision: number}
export type HistorySearchAccess = (source: Readonly<Pick<Source, 'kind' | 'identity' | 'history'>>) => Promise<Record<string, Json> | undefined>
const rowKey = (source: string, epoch: string, ordinal: number) => source + ':' + epoch.slice(7) + ':' + String(ordinal).padStart(12, '0')

// A platform-owned projection of original public exchanges. No public corpus
// mutation or publication is involved. State checkpoints and immutable rows share
// History's storage; loss of this derived namespace is recoverable from sources.
export class HistorySearch {
  readonly #machine: Machine
  readonly #clock: Clock
  readonly #sources: () => readonly HistorySource[]
  readonly #lifetime = new AbortController()
  #unwatch: (() => void) | undefined
  readonly #running: Partial<Record<'berry' | 'native', Promise<void>>> = {}
  #timer: Promise<void> | undefined
  readonly #requested = {berry: false, native: false}
  #opened = false
  #failure: string | undefined
  constructor(machine: Machine, clock: Clock, sources: () => readonly HistorySource[] = () => []) {
    this.#machine = machine; this.#clock = clock; this.#sources = sources
  }
  open(): void {
    if (this.#opened || this.#lifetime.signal.aborted) return
    this.#opened = true
    this.#unwatch = this.#machine.watch(error => {if (error) this.#failure = error.message; else this.#wake()})
    this.#wake()
    this.#timer = (async () => {
      while (!this.#lifetime.signal.aborted) {await this.#clock.wait(5000, this.#lifetime.signal); this.#wake()}
    })().catch(() => {})
  }
  async close(): Promise<void> {this.#opened = false; this.#unwatch?.(); this.#lifetime.abort(); await this.#timer; await Promise.all(Object.values(this.#running))}
  async caughtUp(): Promise<void> {
    this.open(); this.#wake()
    while (Object.values(this.#running).some(Boolean)) await Promise.all(Object.values(this.#running))
  }
  get status() {return {automatic: true, running: Object.values(this.#running).some(Boolean), ...(this.#failure ? {error: this.#failure} : {})}}
  #wake(): void {
    if (!this.#opened || this.#lifetime.signal.aborted) return
    for (const kind of ['berry', 'native'] as const) {
      this.#requested[kind] = true
      if (this.#running[kind]) continue
      this.#running[kind] = (async () => {
        while (this.#requested[kind] && !this.#lifetime.signal.aborted) {
          this.#requested[kind] = false
          if (kind === 'berry') await this.#berry(); else await this.#native()
        }
      })().catch(error => {if (!this.#lifetime.signal.aborted) this.#failure = error instanceof Error ? error.message : 'History projection failed'})
        .finally(() => {delete this.#running[kind]})
    }
  }
  async #store(key: string, source: Source, value: Reference, locator: Record<string, Json>, role: string, transcript = false, message = true): Promise<void> {
    const machine = this.#machine, state = machine.state!, signal = this.#lifetime.signal
    let held = await state.get(heads, key), ordinal = 0
    for await (const items of projectHistory({get: ref => machine.value(ref)}, value, locator, role, signal, transcript, message)) {
      if (ordinal++ < source.progress) continue
      const row = rowKey(key, source.epoch, source.rows), prior = await state.get(rows, row)
      source = {...source, rows: source.rows + 1, progress: ordinal}
      const written = await state.setBatch([{namespace: rows, key: row, version: prior.version, value: {epoch: source.epoch, items} as Json},
        {namespace: heads, key, version: held.version, value: source as Json}], signal)
      held = written[1]!
      await this.#clock.wait(0, signal)
    }
    await state.set(heads, key, held.version, {...source, progress: 0, after: source.after + 1, ...(transcript ? {complete: source.complete} : {})} as Json, signal)
  }
  async #berry(): Promise<void> {
    const machine = this.#machine, state = machine.state!, signal = this.#lifetime.signal
    for (const execution of machine.executions) {
      signal.throwIfAborted()
      if (execution.parentCallId !== null || execution.previousExecutionId || !execution.target.port) continue
      const key = historySourceKey('berry', execution.id), held = await state.get(heads, key)
      let source = (held.value ?? {kind: 'berry', identity: execution.id, history: {execution: execution.id},
        title: execution.id, after: 0, progress: 0, rows: 0, epoch: address([machine.id, machine.generation, execution.id]), complete: true, observed: 0}) as Source
      if (source.due && source.due > this.#clock.now()) continue
      try {
        const page = machine.queries.messageReferences(execution.id, source.after, undefined, 8)
        if (!page.records.length) continue
        const view = await describeExecution(machine, machine.inspect(machine.queries.latest(execution.id)), {context: false})
        const {error: _error, due: _due, ...healthy} = source
        source = {...healthy, title: view.agent?.title ?? view.description, observed: page.total}
        for (const item of page.records) {
          await this.#store(key, source, reference(item.record.content), {history: source.history, position: source.after,
            execution: item.executionId, sequence: item.record.sequence}, item.record.direction === 'input' ? item.record.source ? 'external-input' : 'user' : 'assistant', false, item.record.kind === 'message')
          source = (await state.get(heads, key)).value as Source
        }
        if (source.after < page.total) this.#requested.berry = true
      } catch (error) {
        if (signal.aborted || !machine.available) throw error
        const current = await state.get(heads, key)
        await state.set(heads, key, current.version, {...(current.value as Source | null ?? source),
          error: error instanceof Error ? error.message.slice(0, 256) : 'Original history unavailable', due: this.#clock.now() + 30000} as Json, signal)
      }
    }
  }
  async #native(): Promise<void> {
    const state = this.#machine.state!, signal = this.#lifetime.signal
    for (const owner of this.#sources()) {
      signal.throwIfAborted()
      const scanKey = historySourceKey('native-owner', owner.identity), saved = await state.get(scans, scanKey)
      let scan = saved.value as Scan | null
      if (scan && scan.due > this.#clock.now()) continue
      try {
        if (!scan || !scan.items.length && !scan.next) scan = {epoch: address([owner.identity, this.#clock.now()]), items: [], complete: false, due: 0}
        if (!scan.items.length) {
          const page = await owner.list(scan.next, signal)
          scan = {epoch: scan.epoch, items: [...page.items], ...(page.cursor ? {next: page.cursor} : {}), complete: page.supported && page.complete, due: 0}
        }
        const item = scan.items[0]
        if (item) {
          const key = historySourceKey('native', owner.identity + ':' + item.session.$ref), held = await state.get(heads, key)
          let source = held.value as Source | null
          try {
          const changed = !source || source.stamp !== item.updatedAt || !item.updatedAt && this.#clock.now() - source.observed >= 300000
          if (changed || source?.error || !source?.complete || source.after === 0) {
            if (changed || !source?.transcript || source.after !== 0) {
              const captured = await owner.capture(item.session, signal)
              source = {kind: 'native', identity: owner.identity, history: {source: owner.id, session: item.session},
              title: item.title ?? item.cwd, cwd: item.cwd, ...(item.updatedAt ? {stamp: item.updatedAt} : {}),
              epoch: captured.transcript.$ref, transcript: captured.transcript, after: 0, rows: 0, progress: 0,
                complete: captured.coverage === 'complete', observed: this.#clock.now(), seen: scan.epoch}
              await state.set(heads, key, held.version, source as Json, signal)
            }
            const {error: _error, ...healthy} = source
            source = {...healthy, seen: scan.epoch}
            await this.#store(key, source, source.transcript!, {history: source.history, position: 0}, 'assistant', true)
          } else if (source.seen !== scan.epoch) await state.set(heads, key, held.version, {...source, title: item.title ?? item.cwd, cwd: item.cwd, seen: scan.epoch} as Json, signal)
          } catch (error) {
            if (signal.aborted || !this.#machine.available) throw error
            const current = await state.get(heads, key)
            const original = current.value as Source | null ?? {kind: 'native', identity: owner.identity,
              history: {source: owner.id, session: item.session}, title: item.title ?? item.cwd, cwd: item.cwd,
              after: 0, progress: 0, rows: 0, epoch: address([owner.identity, item.session]), complete: false, observed: this.#clock.now()}
            await state.set(heads, key, current.version, {...original, seen: scan.epoch,
              error: error instanceof Error ? error.message.slice(0, 256) : 'Native history unavailable'} as Json, signal)
          }
          scan.items.shift()
        }
        const more = scan.items.length > 0 || !!scan.next
        if (!more) {
          // Absence is usable only after the source confirms a complete scan.
          if (scan.complete) for (const key of await this.#keys(heads)) {
            const held = await state.get(heads, key), source = held.value as Source | null
            if (source?.kind === 'native' && source.identity === owner.identity && source.seen !== scan.epoch)
              await state.set(heads, key, held.version, null, signal)
          }
          scan.due = this.#clock.now() + 60000
        } else this.#requested.native = true
        await state.set(scans, scanKey, saved.version, scan as Json, signal)
      } catch (error) {
        if (signal.aborted || !this.#machine.available) throw error
        const value = {epoch: scan?.epoch ?? address(owner.identity), items: scan?.items ?? [], ...(scan?.next ? {next: scan.next} : {}),
          complete: false, due: this.#clock.now() + 30000, error: error instanceof Error ? error.message.slice(0, 256) : 'Native history unavailable'}
        const current = await state.get(scans, scanKey)
        await state.set(scans, scanKey, current.version, value, signal)
      }
    }
  }
  async #keys(namespace: string): Promise<string[]> {
    const result: string[] = []; let after = ''
    for (;;) {const page = this.#machine.state!.keys(namespace, '', after, 256); result.push(...page); if (page.length < 256) return result; after = page.at(-1)!}
  }
  async search(query: string, limit: number, access: HistorySearchAccess, signal: AbortSignal, cursor?: HistorySearchCursor) {
    signal = AbortSignal.any([signal, this.#lifetime.signal])
    signal.throwIfAborted()
    if (!query.trim() || !query.isWellFormed() || Buffer.byteLength(query) > 8192 || !Number.isInteger(limit) || limit < 1 || limit > 16) throw new Error('A bounded query and result limit are required')
    const fingerprint = address(query), machine = this.#machine, state = machine.state!, revision = state.version(heads)
    if (cursor && (cursor.query !== fingerprint || cursor.generation !== machine.generation || typeof cursor.source !== 'string'
      || !Number.isSafeInteger(cursor.row) || cursor.row < 0)) throw new Error('Search cursor belongs to another query or generation')
    if (cursor && cursor.revision !== revision) throw new Error('History index changed while paging; restart this query')
    const found: {text: string; score: number; metadata: Record<string, Json>; owner: Source}[] = []
    let scanned = 0, pending = false, next: HistorySearchCursor | undefined
    // Coverage includes sources not indexed yet. Otherwise startup could present
    // an empty result as a complete search of an existing archive.
    for (const execution of machine.executions) {
      if (execution.parentCallId !== null || execution.previousExecutionId || !execution.target.port) continue
      const total = machine.queries.messageReferences(execution.id, 0, undefined, 1).total
      if (!total) continue
      const source = {kind: 'berry' as const, identity: execution.id, history: {execution: execution.id}}
      if (!await access(source)) continue
      const saved = (await state.get(heads, historySourceKey('berry', execution.id))).value as Source | null
      pending ||= !saved || saved.after < total || !!saved.error
    }
    for (const owner of this.#sources()) {
      if (!await access({kind: 'native', identity: owner.identity, history: {source: owner.id}})) continue
      const scan = (await state.get(scans, historySourceKey('native-owner', owner.identity))).value as Scan | null
      pending ||= !scan || !scan.complete || !!scan.error || !!scan.items.length || !!scan.next
    }
    for (const key of await this.#keys(heads)) {
      if (cursor && key < cursor.source) continue
      const held = await state.get(heads, key), source = held.value as Source | null
      if (!source) continue
      if (source.kind === 'native' && !this.#sources().some(owner => owner.identity === source.identity)) continue
      const history = await access(source)
      if (!history) continue
      pending ||= !source.complete || !!source.error || source.progress > 0 || (source.kind === 'native' ? source.after === 0
        : source.after < machine.queries.messageReferences(String(source.history.execution), 0, undefined, 1).total)
      for (let row = cursor?.source === key ? cursor.row : 0; row < source.rows; row++) {
        signal.throwIfAborted()
        if (scanned >= 512) {next = {source: key, row, query: fingerprint, generation: machine.generation, revision}; break}
        const retained = (await state.get(rows, rowKey(key, source.epoch, row))).value as Row | null
        if (!retained || retained.epoch !== source.epoch) throw new Error('Original history projection is unavailable')
        scanned++
        for (const item of retained.items) {
          const selected = {...item.source, history}
          found.push({text: item.text, score: 0, owner: source, metadata: {kind: 'conversation', title: source.title, role: item.role,
            ...(source.cwd ? {cwd: source.cwd} : {}), source: selected}})
        }
      }
      if (next) break
    }
    const hits: Omit<typeof found[number], 'owner'>[] = []; let bytes = 0
    const scores = lexicalScores(query, found.map(item => item.text))
    found.forEach((item, index) => {item.score = scores[index]!})
    for (const hit of found.filter(item => item.score > 0).sort((a, b) => b.score - a.score).slice(0, limit)) {
      signal.throwIfAborted()
      if (!await access(hit.owner) || hit.owner.kind === 'native' && !this.#sources().some(owner => owner.identity === hit.owner.identity)) continue
      const source = hit.metadata.source as Record<string, Json>, history = source.history as Record<string, Json>
      const root = history.execution ? machine.queries.messageReferences(String(history.execution), Number(source.position), undefined, 1).records[0] : undefined
      const transcript = typeof source.transcript === 'string' ? reference(source.transcript) : undefined
      const page = await readHistoryValue({get: ref => machine.value(ref)}, root ? reference(root.record.content) : transcript!,
        {value: reference(String(source.value)), path: source.path as (string | number)[], offset: Number(source.startByte), limit: Math.max(4, Number(source.endByte) - Number(source.startByte))}, transcript)
      if (page.text !== hit.text || page.digest !== source.digest) throw new Error('Indexed text does not match its original source')
      if (!await access(hit.owner)) continue
      const {owner: _owner, ...result} = hit
      bytes += Buffer.byteLength(JSON.stringify(result)); if (bytes > 32768) break
      hits.push(result)
    }
    pending ||= revision !== state.version(heads)
    signal.throwIfAborted()
    return {mode: 'lexical', algorithm: 'bm25-unicode-v1', hits, cursor: next ?? null,
      coverage: {scope: 'permitted-original-history', complete: !next && !pending && !this.#failure, pending, scanned, ...(this.#failure ? {error: this.#failure} : {})}}
  }
}
