import type {Machine} from './machine.ts'
import type {Clock} from './control/clock.ts'
import {address, type Json} from './memory/value.ts'
import {isReference, reference, type Reference} from './memory/reference.ts'
import type {HistorySource} from './history-source.ts'
import {historySourceKey, projectHistory, type HistorySpan} from './history-projection.ts'
import {readHistoryValue} from './history-read.ts'
import {readTranscript} from './ports/transcript.ts'
import {describeExecution} from './agents.ts'
import {lexicalDocument, lexicalScore, lexicalTokens} from './retrieval.ts'
import {isObject} from '../utils/object.ts'

const heads = 'machine.history-search.sources', rows = 'machine.history-search.rows', scans = 'machine.history-search.scans'
type Source = {kind: 'berry' | 'native'; identity: string; history: Record<string, Json>; title: string; cwd?: string;
  after: number; progress: number; rows: number; epoch: string; complete: boolean; observed: number;
  transcript?: Reference; contentDigest?: string; stamp?: string; seen?: string; error?: string; due?: number}
type Row = {epoch: string; items: readonly HistorySpan[]}
type CachedRow = {version: number; value: Row; documents: ReturnType<typeof lexicalDocument>[]; bytes: number}
type Scan = {epoch: string; cursor?: Reference; items: {session: Reference; cwd: string; title?: string; updatedAt?: string}[];
  next?: Reference; complete: boolean; due: number; error?: string}
type Prefix = {key: string; epoch: string; rows: number}
export type HistorySelection = Readonly<{execution: string} | {source: string; session: Reference; agent?: string}>
type Snapshot = {type: 'history-search.snapshot'; machine: string; generation: number; query: string; history?: HistorySelection; revision: number; pending: boolean; sources: Prefix[]}
export type HistorySearchCursor = {snapshot: Reference; after: {score: number; id: string}}
export type HistorySearchAccess = (source: Readonly<Pick<Source, 'kind' | 'identity' | 'history'>>) => Promise<Record<string, Json> | undefined>
const rowKey = (source: string, epoch: string, ordinal: number) => source + ':' + epoch.slice(7) + ':' + String(ordinal).padStart(12, '0')
function selectHistory(value: unknown): HistorySelection {
  const identifier = (value: unknown): value is string => typeof value === 'string' && !!value.trim() && value.length <= 1024 && value.isWellFormed()
  if (isObject(value)) {
    if (identifier(value.execution) && Object.keys(value).every(key => key === 'execution')) return {execution: value.execution}
    if (identifier(value.source) && isObject(value.session) && isReference(value.session as Json) && (value.agent === undefined || identifier(value.agent))
      && Object.keys(value).every(key => ['source', 'session', 'agent'].includes(key)))
      return {source: value.source, session: value.session as Reference}
  }
  throw new Error('History selection requires an original Berry instance or native source and session')
}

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
  readonly #cache = new Map<string, CachedRow>()
  readonly #hydrated = new Map<string, {epoch: string; rows: number}>()
  readonly #cacheBytes: number
  readonly #cacheEntries: number
  #bytes = 0
  constructor(machine: Machine, clock: Clock, sources: () => readonly HistorySource[] = () => [],
    options: Readonly<{cacheBytes?: number; cacheEntries?: number}> = {}) {
    this.#machine = machine; this.#clock = clock; this.#sources = sources
    this.#cacheBytes = options.cacheBytes ?? 64 * 1024 * 1024; this.#cacheEntries = options.cacheEntries ?? 65536
    if (![this.#cacheBytes, this.#cacheEntries].every(value => Number.isSafeInteger(value) && value >= 0))
      throw new Error('Invalid history search cache capacity')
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
  async close(): Promise<void> {
    this.#opened = false; this.#unwatch?.(); this.#lifetime.abort(); await this.#timer; await Promise.all(Object.values(this.#running))
    this.#cache.clear(); this.#hydrated.clear(); this.#bytes = 0
  }
  async caughtUp(): Promise<void> {
    this.open(); this.#wake()
    while (Object.values(this.#running).some(Boolean)) await Promise.all(Object.values(this.#running))
  }
  get status() {return {automatic: true, running: Object.values(this.#running).some(Boolean), ...(this.#failure ? {error: this.#failure} : {})}}
  get cache() {return {entries: this.#cache.size, bytes: this.#bytes, capacityBytes: this.#cacheBytes, capacityEntries: this.#cacheEntries}}
  async #nativeDigest(transcript: Reference, signal: AbortSignal) {
    const original = readTranscript(await this.#machine.value(transcript.$ref))
    signal.throwIfAborted()
    // Original protocol updates include text, attachments and activity changes.
    // Their immutable chunks exclude this replay's synthetic report/capture IDs.
    return address({coverage: original.coverage, entries: original.entries,
      ...(original.updates ? {updates: original.updates} : {chunks: original.chunks})})
  }
  #remember(key: string, version: number, value: Row): CachedRow {
    const previous = this.#cache.get(key)
    if (previous) {this.#cache.delete(key); this.#bytes -= previous.bytes}
    const documents = value.items.map(item => lexicalDocument(item.text))
    // Payload/token accounting and a separate entry bound limit resident state.
    // This is a cache allowance, not a claim about the JavaScript heap size.
    const bytes = Buffer.byteLength(key) + Buffer.byteLength(JSON.stringify(value)) + 256
      + documents.reduce((sum, document) => sum + 128 + [...document.counts.keys()].reduce((n, term) => n + Buffer.byteLength(term) + 64, 0), 0)
    const cached = {version, value, documents, bytes}
    if (this.#lifetime.signal.aborted || bytes > this.#cacheBytes || this.#cacheEntries === 0) return cached
    while (this.#bytes + bytes > this.#cacheBytes || this.#cache.size >= this.#cacheEntries) {
      const [oldKey, old] = this.#cache.entries().next().value!
      this.#cache.delete(oldKey); this.#bytes -= old.bytes
    }
    this.#cache.set(key, cached); this.#bytes += bytes
    return cached
  }
  async #row(key: string, epoch: string): Promise<CachedRow> {
    const state = this.#machine.state!, version = state.version(rows, key), cached = this.#cache.get(key)
    if (cached?.version === version) {
      this.#cache.delete(key); this.#cache.set(key, cached)
      if (cached.value.epoch !== epoch) throw new Error('Original history projection is unavailable')
      return cached
    }
    const held = await state.get(rows, key), value = held.value as Row | null
    if (!value || value.epoch !== epoch) throw new Error('Original history projection is unavailable')
    return this.#remember(key, held.version, value)
  }
  async #warm(key: string, source: Source): Promise<void> {
    if (!this.#cacheBytes || !this.#cacheEntries) return
    const previous = this.#hydrated.get(key), signal = this.#lifetime.signal
    for (let row = previous?.epoch === source.epoch ? previous.rows : 0; row < source.rows; row += 32) {
      signal.throwIfAborted()
      await Promise.all(Array.from({length: Math.min(32, source.rows - row)}, (_, index) => this.#row(rowKey(key, source.epoch, row + index), source.epoch)))
      await this.#clock.wait(0, signal)
    }
    this.#mark(key, source)
  }
  #mark(key: string, source: Source): void {
    if (!this.#cacheEntries) return
    this.#hydrated.delete(key)
    if (this.#hydrated.size >= this.#cacheEntries) this.#hydrated.delete(this.#hydrated.keys().next().value!)
    this.#hydrated.set(key, {epoch: source.epoch, rows: source.rows})
  }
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
  // Rows commit with the source head that accounts for them, at most 64 rows
  // per commit; an interrupted projection resumes from the last head.
  async #store(key: string, source: Source, entries: readonly Readonly<{value: Reference; locator: Record<string, Json>; role: string;
    transcript?: boolean; message?: boolean}>[]): Promise<void> {
    const machine = this.#machine, state = machine.state!, signal = this.#lifetime.signal
    let held = await state.get(heads, key), pending: {namespace: string; key: string; version: number; value: Json}[] = []
    const commit = async () => {
      const written = await state.setBatch([...pending, {namespace: heads, key, version: held.version, value: source as Json}], signal)
      for (const [index, row] of pending.entries()) this.#remember(row.key, written[index]!.version, written[index]!.value as Row)
      held = written.at(-1)!; pending = []
      await this.#clock.wait(0, signal)
    }
    for (const entry of entries) {
      let ordinal = 0
      for await (const items of projectHistory({get: ref => machine.value(ref)}, entry.value, entry.locator, entry.role, signal, entry.transcript ?? false, entry.message ?? true)) {
        if (ordinal++ < source.progress) continue
        const row = rowKey(key, source.epoch, source.rows)
        pending.push({namespace: rows, key: row, version: state.version(rows, row), value: {epoch: source.epoch, items} as Json})
        source = {...source, rows: source.rows + 1, progress: ordinal}
        if (pending.length >= 64) await commit()
      }
      source = {...source, progress: 0, after: source.after + 1}
    }
    await commit()
    this.#mark(key, source)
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
        await this.#warm(key, source)
        const page = machine.queries.messageReferences(execution.id, source.after, undefined, 8)
        if (!page.records.length) continue
        const view = await describeExecution(machine, machine.inspect(machine.queries.latest(execution.id)), {context: false})
        const {error: _error, due: _due, ...healthy} = source
        source = {...healthy, title: view.agent?.title ?? view.description, observed: page.total}
        await this.#store(key, source, page.records.map((item, index) => ({value: reference(item.record.content),
          locator: {history: source.history, position: source.after + index, execution: item.executionId, sequence: item.record.sequence},
          role: item.record.direction === 'input' ? item.record.source ? 'external-input' : 'user' : 'assistant', message: item.record.kind === 'message'})))
        source = (await state.get(heads, key)).value as Source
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
              const history = {source: owner.id, session: item.session}, complete = captured.coverage === 'complete'
              const contentDigest = await this.#nativeDigest(captured.transcript, signal)
              const previousDigest = source?.contentDigest ?? (source?.transcript && source.after === 1
                ? await this.#nativeDigest(source.transcript, signal) : undefined)
              if (source && source.after === 1 && source.progress === 0 && source.complete === complete && previousDigest === contentDigest) {
                // A fresh observation/capture ID is not a new text projection.
                // Keep its authenticated original spans and cursor epoch intact.
                const {stamp: _stamp, error: _error, ...healthy} = source
                source = {...healthy, contentDigest, title: item.title ?? item.cwd, cwd: item.cwd,
                  ...(item.updatedAt ? {stamp: item.updatedAt} : {}), observed: this.#clock.now(), seen: scan.epoch}
              } else source = {kind: 'native', identity: owner.identity, history,
              title: item.title ?? item.cwd, cwd: item.cwd, ...(item.updatedAt ? {stamp: item.updatedAt} : {}),
              epoch: captured.transcript.$ref, transcript: captured.transcript, after: 0, rows: 0, progress: 0,
                contentDigest, complete, observed: this.#clock.now(), seen: scan.epoch}
              await state.set(heads, key, held.version, source as Json, signal)
            }
            const {error: _error, ...healthy} = source
            source = {...healthy, seen: scan.epoch}
            if (source.after === 0 || source.progress > 0)
              await this.#store(key, source, [{value: source.transcript!, locator: {history: source.history, position: 0}, role: 'assistant', transcript: true}])
            else await this.#warm(key, source)
          } else {
            await this.#warm(key, source)
            if (source.seen !== scan.epoch) await state.set(heads, key, held.version, {...source, title: item.title ?? item.cwd, cwd: item.cwd, seen: scan.epoch} as Json, signal)
          }
          } catch (error) {
            if (signal.aborted || !this.#machine.available) throw error
            const current = await state.get(heads, key)
            const original = current.value as Source | null ?? {kind: 'native', identity: owner.identity,
              history: {source: owner.id, session: item.session}, title: item.title ?? item.cwd, cwd: item.cwd,
              after: 0, progress: 0, rows: 0, epoch: address([owner.identity, item.session]), complete: false, observed: this.#clock.now()}
            await state.set(heads, key, current.version, {...original, seen: scan.epoch,
              error: error instanceof Error ? error.message.slice(0, 256) : 'Native history unavailable'} as Json, signal)
          }
          scan = {...scan, items: scan.items.slice(1)}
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
  async search(query: string | undefined, limit: number, access: HistorySearchAccess, signal: AbortSignal,
    cursor?: HistorySearchCursor, history?: HistorySelection) {
    signal = AbortSignal.any([signal, this.#lifetime.signal])
    signal.throwIfAborted()
    const machine = this.#machine, state = machine.state!
    let selection = history === undefined ? undefined : selectHistory(history)
    let snapshot: Snapshot | undefined
    if (cursor) {
      try {
        if (!isReference(cursor.snapshot) || !isObject(cursor.after) || typeof cursor.after.id !== 'string'
          || typeof cursor.after.score !== 'number' || !Number.isFinite(cursor.after.score) || cursor.after.score <= 0) throw new Error()
        const value = await machine.value(cursor.snapshot.$ref)
        if (!isObject(value) || value.type !== 'history-search.snapshot' || value.machine !== machine.id || value.generation !== machine.generation
          || typeof value.query !== 'string' || !Number.isSafeInteger(value.revision) || typeof value.pending !== 'boolean'
          || !Array.isArray(value.sources) || value.sources.length > 4096) throw new Error()
        snapshot = value as Snapshot
        if (snapshot.history !== undefined) snapshot = {...snapshot, history: selectHistory(snapshot.history)}
        const keys = new Set<string>()
        for (const source of snapshot.sources) if (!isObject(source) || typeof source.key !== 'string' || typeof source.epoch !== 'string'
          || !Number.isSafeInteger(source.rows) || source.rows < 0 || keys.has(source.key)) throw new Error()
        else keys.add(source.key)
      } catch {throw new Error('History search cursor is unavailable for this machine generation')}
      if (query !== undefined && query !== snapshot.query) throw new Error('Search cursor belongs to another query; continue with cursor only')
      if (selection && address(selection) !== address(snapshot.history ?? null))
        throw new Error('Search cursor belongs to another history selection; continue with cursor only')
      selection = snapshot.history
      query = snapshot.query
    }
    if (typeof query !== 'string' || !query.trim() || !query.isWellFormed() || Buffer.byteLength(query) > 8192
      || !Number.isInteger(limit) || limit < 1 || limit > 16) throw new Error('A bounded query or returned cursor and result limit are required')
    let pending = false, changed = false, scopeChanged = false
    const matches = (source: Pick<Source, 'kind' | 'history'>) => !selection || ('execution' in selection
      ? source.kind === 'berry' && source.history.execution === selection.execution
      : source.kind === 'native' && source.history.source === selection.source
        && source.history.session !== undefined && isReference(source.history.session) && source.history.session.$ref === selection.session.$ref)
    // Coverage includes sources not indexed yet. Otherwise startup could present
    // an empty result as a complete search of an existing archive.
    for (const execution of machine.executions) {
      if (execution.parentCallId !== null || execution.previousExecutionId || !execution.target.port) continue
      const total = machine.queries.messageReferences(execution.id, 0, undefined, 1).total
      if (!total) continue
      const source = {kind: 'berry' as const, identity: execution.id, history: {execution: execution.id}}
      if (!matches(source)) continue
      if (!await access(source)) continue
      const saved = (await state.get(heads, historySourceKey('berry', execution.id))).value as Source | null
      pending ||= !saved || saved.after < total || !!saved.error
    }
    for (const owner of this.#sources()) {
      if (selection && ('execution' in selection || selection.source !== owner.id)) continue
      if (!await access({kind: 'native', identity: owner.identity, history: {source: owner.id}})) continue
      const scan = (await state.get(scans, historySourceKey('native-owner', owner.identity))).value as Scan | null
      pending ||= !scan || !scan.complete || !!scan.error || !!scan.items.length || !!scan.next
    }
    const active = (source: Source) => source.kind !== 'native' || this.#sources().some(owner => owner.identity === source.identity)
    if (!snapshot) {
      const sources: Prefix[] = []
      for (const key of await this.#keys(heads)) {
        signal.throwIfAborted()
        const source = (await state.get(heads, key)).value as Source | null
        if (!source || !matches(source) || !active(source) || !await access(source)) continue
        pending ||= !source.complete || !!source.error || source.progress > 0 || (source.kind === 'native' ? source.after === 0
          : source.after < machine.queries.messageReferences(String(source.history.execution), 0, undefined, 1).total)
        sources.push({key, epoch: source.epoch, rows: source.rows})
        if (sources.length > 4096) throw new Error('History search source limit exceeded')
      }
      snapshot = {type: 'history-search.snapshot', machine: machine.id, generation: machine.generation, query,
        ...(selection ? {history: selection} : {}),
        revision: state.version(heads), pending, sources}
    }
    const selected = snapshot
    const current = async (prefix: Prefix) => {
      const source = (await state.get(heads, prefix.key)).value as Source | null
      if (!source || !matches(source) || source.epoch !== prefix.epoch || source.rows < prefix.rows || !active(source))
        throw new Error('An original history source changed or was withdrawn; restart this query')
      changed ||= source.rows !== prefix.rows
      return source
    }
    // Two passes share one observed source prefix and the bounded parsed-row
    // cache. Each cached row is checked against its accepted State version;
    // corpus statistics include only currently permitted source prefixes.
    const documents = async function* (owner: HistorySearch) {
      let scanned = 0, yieldedAt = owner.#clock.now()
      for (const prefix of selected.sources) {
        const source = await current(prefix), history = await access(source)
        if (!history) {
          if (cursor) throw new Error('History search access changed; restart this query')
          scopeChanged = true; continue
        }
        for (let start = 0; start < prefix.rows; start += 32) {
          signal.throwIfAborted()
          const batch = await Promise.all(Array.from({length: Math.min(32, prefix.rows - start)}, (_, index) => owner.#row(rowKey(prefix.key, prefix.epoch, start + index), prefix.epoch)))
          for (const [offset, retained] of batch.entries()) {
            if (++scanned % 128 === 0 && owner.#clock.now() - yieldedAt >= 8) {
              await owner.#clock.wait(0, signal); yieldedAt = owner.#clock.now()
            }
            for (const [index, item] of retained.value.items.entries()) yield {item, source, history, prefix,
              id: rowKey(prefix.key, prefix.epoch, start + offset) + ':' + index, document: retained.documents[index]!}
          }
        }
      }
    }
    const terms = [...new Set(lexicalTokens(query))], statistics = {documents: 0, tokens: 0, frequency: new Map<string, number>()}
    for await (const {document} of documents(this)) {
      statistics.documents++; statistics.tokens += document.length
      for (const term of terms) if (document.counts.has(term)) statistics.frequency.set(term, (statistics.frequency.get(term) ?? 0) + 1)
    }
    type Candidate = {text: string; score: number; metadata: Record<string, Json>; owner: Source; prefix: Prefix; id: string}
    const ranked: Candidate[] = []
    const compare = (a: {score: number; id: string}, b: {score: number; id: string}) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    for await (const {item, source, history, prefix, id, document} of documents(this)) {
      const score = lexicalScore(document, terms, statistics)
      if (score <= 0 || cursor && compare({score, id}, cursor.after) <= 0) continue
      const candidate: Candidate = {text: item.text, score, owner: source, prefix, id,
        metadata: {kind: 'conversation', title: source.title, role: item.role,
          ...(source.cwd ? {cwd: source.cwd} : {}), source: {...item.source, history}}}
      const index = ranked.findIndex(hit => compare(candidate, hit) < 0)
      ranked.splice(index < 0 ? ranked.length : index, 0, candidate)
      if (ranked.length > limit + 1) ranked.pop()
    }
    const hits: Omit<Candidate, 'owner' | 'prefix' | 'id'>[] = []
    let bytes = 0, after: HistorySearchCursor['after'] | undefined
    for (const hit of ranked.slice(0, limit)) {
      signal.throwIfAborted()
      await current(hit.prefix)
      if (!await access(hit.owner)) {scopeChanged = true; continue}
      const source = hit.metadata.source as Record<string, Json>, history = source.history as Record<string, Json>
      const root = history.execution ? machine.queries.messageReferences(String(history.execution), Number(source.position), undefined, 1).records[0] : undefined
      const transcript = typeof source.transcript === 'string' ? reference(source.transcript) : undefined
      const page = await readHistoryValue({get: ref => machine.value(ref)}, root ? reference(root.record.content) : transcript!,
        {value: reference(String(source.value)), path: source.path as (string | number)[], offset: Number(source.startByte), limit: Math.max(4, Number(source.endByte) - Number(source.startByte))}, transcript)
      if (page.text !== hit.text || page.digest !== source.digest) throw new Error('Indexed text does not match its original source')
      await current(hit.prefix)
      if (!await access(hit.owner)) {scopeChanged = true; continue}
      const {owner: _owner, prefix: _prefix, id: _id, ...result} = hit
      bytes += Buffer.byteLength(JSON.stringify(result)); if (bytes > 31744) break
      hits.push(result)
      after = {score: hit.score, id: hit.id}
    }
    if (!selected.history) changed ||= selected.revision !== state.version(heads)
    signal.throwIfAborted()
    const next: HistorySearchCursor | null = after && ranked.length > hits.length
      ? {snapshot: cursor?.snapshot ?? reference(await machine.retain(selected as Json)), after} : null
    return {mode: 'lexical', algorithm: 'bm25-unicode-global-v1', hits, cursor: next,
      coverage: {scope: 'permitted-original-history', complete: !pending && !selected.pending && !changed && !scopeChanged && !this.#failure,
        history: selected.history ?? null,
        pending: pending || selected.pending, newer: changed, scanned: selected.sources.reduce((sum, source) => sum + source.rows, 0),
        passages: statistics.documents, revision: selected.revision, ...(this.#failure ? {error: this.#failure} : {})}}
  }
}
