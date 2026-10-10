import {utf8Length} from '../../utils/utf8.ts'
import {RetrievalResource, RetrievalRefusal, validateCorpusUpdate, validatePassage, validateRetrievalSpace, validateRetrievalVector, retrievalLimits,
  type CorpusUpdate, type CorpusView, type CorpusPage, type CorpusPageRequest, type Passage, type RetrievalQuery, type RetrievalResult, type RetrievalSpace} from '../../machine/retrieval.ts'
import {address, immutable, type Json} from '../../machine/memory/value.ts'
import {reference, isReference, type Reference} from '../../machine/memory/memory.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import type {BindingContext} from '../contracts.ts'
import type {HostChannel} from '../../server/channel.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {validateInput} from '../../machine/control/tool-definition.ts'

type Entry = Readonly<{source: Reference; vector?: Reference}>
type Snapshot = Readonly<{format: 'berry.retained-index/2'; scope: string; space: RetrievalSpace | null; entries: readonly Entry[]}>
type VectorRecord = Readonly<{format: 'berry.retained-vector/1'; contentHash: string; space: RetrievalSpace; purpose: 'document'; vector: readonly number[]}>
type Row = {passage: Passage; source: Reference; vector?: readonly number[]; vectorRef?: Reference}
type Loaded = {view: CorpusView; rows: Row[]; predecessor: boolean}
const bytes = (text: string) => utf8Length(text)

// One State head selects retained sources and vector records. No mutable index,
// background derivation, source authority or second acceptance mechanism exists.
export class RetainedIndexResource extends RetrievalResource implements HostChannel {
  static channelName(component: string): string {
    return 'recall-' + address({component, channel: 'berry.retained-index'}).slice(7, 63)
  }
  readonly name: string
  readonly #clock: Clock
  #subscribers = 0
  // Disposable verified bytes for exactly one selected immutable root. State is
  // reread on every request; no pending load or caller lifetime is shared.
  #loaded: Loaded | undefined
  readonly #access: BindingContext
  readonly #corpus: string
  readonly #lifetime = new AbortController()
  constructor(component: string, access: BindingContext, corpus: string, clock: Clock = new SystemClock()) {
    // This is the original access-scope recipe, not the current Tool revision.
    super(component, address({implementation: 'berry.retained-index/1', machine: access.machineId, component, corpus}))
    if (!access.content.retain) throw new Error('Retained index requires ordinary Content retention')
    this.#access = access; this.#corpus = corpus; this.#clock = clock; this.name = RetainedIndexResource.channelName(component)
  }
  async close(): Promise<void> {this.#loaded = undefined; this.#lifetime.abort(new Error('Retained index access is closed'))}
  #signal(signal: AbortSignal): AbortSignal {
    const combined = AbortSignal.any([signal, this.#lifetime.signal]); combined.throwIfAborted(); return combined
  }
  async #value(ref: string, signal: AbortSignal): Promise<Json> {
    signal.throwIfAborted()
    const value = await this.#access.content.value(ref)
    signal.throwIfAborted()
    if (address(value) !== ref) throw new Error('Retained index content does not match its original address')
    return value
  }
  #view(version: number, root: string | null, space: RetrievalSpace | null, rows: readonly Row[]): CorpusView {
    const indexed = rows.filter(row => row.vector !== undefined).length
    return immutable({version, root, passages: rows.length, indexed, missing: rows.length - indexed, space, limits: retrievalLimits})
  }
  #bounds(rows: readonly Row[], space: RetrievalSpace | null): void {
    if (rows.length > retrievalLimits.passages) throw new Error('Corpus exceeds 1024 passages')
    if (space && space.dimensions * rows.length > retrievalLimits.vectorValues) throw new Error('Selected space and passage count exceed the vector-value allowance; use a smaller explicit corpus or compatible dimension count')
    const ids = new Set<string>(); let textBytes = 0, vectorValues = 0
    for (const row of rows) {
      validatePassage(row.passage)
      if (ids.has(row.passage.id)) throw new Error('Corpus contains duplicate passage IDs')
      ids.add(row.passage.id); textBytes += bytes(row.passage.text)
      if (row.vector !== undefined) {
        if (!space) throw new Error('A lexical corpus cannot contain undeclared vectors')
        validateRetrievalVector(row.vector, space); vectorValues += row.vector.length
      }
    }
    if (textBytes > retrievalLimits.corpusBytes) throw new Error('Corpus exceeds its 8 MiB UTF-8 text bound')
    if (vectorValues > retrievalLimits.vectorValues) throw new Error('Corpus exceeds its retained vector-value allowance')
  }
  async #load(signal: AbortSignal): Promise<Loaded> {
    signal.throwIfAborted()
    const selected = await this.#access.state.get('retrieval', this.#corpus)
    signal.throwIfAborted()
    if (selected.value === null && selected.version === 0) return {view: this.#view(0, null, null, []), rows: [], predecessor: false}
    if (!isReference(selected.value)) throw new Error('Invalid retained corpus selection; no empty fallback is permitted')
    const root = selected.value.$ref
    if (this.#loaded?.view.version === selected.version && this.#loaded.view.root === root) return this.#loaded
    const snapshot = await this.#value(root, signal)
    if (!isObject(snapshot) || !hasKeys(snapshot, ['format', 'scope', 'space', 'entries']) || snapshot.scope !== this.identity
      || !['berry.retained-index/1', 'berry.retained-index/2'].includes(String(snapshot.format)) || !Array.isArray(snapshot.entries))
      throw new Error('Incompatible retained corpus snapshot')
    const predecessor = snapshot.format === 'berry.retained-index/1', space = snapshot.space as RetrievalSpace | null
    if (space !== null) validateRetrievalSpace(space)
    if (snapshot.entries.length > (predecessor ? 64 : retrievalLimits.passages)) throw new Error('Retained corpus exceeds its original format bound')
    const rows: Row[] = []
    for (const value of snapshot.entries) {
      if (!isObject(value) || !hasKeys(value, ['source'], ['vector'])) throw new Error('Invalid retained passage entry')
      const source = value.source as Json
      if (!isReference(source)) throw new Error('Invalid retained passage reference')
      const passage = await this.#value(source.$ref, signal)
      if (predecessor && (!isObject(passage) || !hasKeys(passage, ['id', 'text'], ['origin']))) throw new Error('Invalid original passage format')
      validatePassage(passage)
      const row: Row = {passage, source}
      if (value.vector !== undefined) {
        if (!space) throw new Error('Lexical snapshot contains undeclared vectors')
        if (predecessor) {validateRetrievalVector(value.vector, space); row.vector = value.vector}
        else {
          const vector = value.vector as Json
          if (!isReference(vector)) throw new Error('Invalid retained vector reference')
          const retained = await this.#value(vector.$ref, signal)
          if (!isObject(retained) || !hasKeys(retained, ['format', 'contentHash', 'space', 'purpose', 'vector'])
            || retained.format !== 'berry.retained-vector/1' || retained.purpose !== 'document'
            || retained.contentHash !== address(passage.text) || address(retained.space) !== address(space))
            throw new Error('Retained vector does not match the original text and embedding space')
          validateRetrievalVector(retained.vector, space)
          row.vector = retained.vector; row.vectorRef = vector
        }
      } else if (predecessor && space) throw new Error('Original semantic snapshot is missing a document vector')
      rows.push(row)
    }
    this.#bounds(rows, space)
    if (predecessor && rows.reduce((n, row) => n + bytes(row.passage.text), 0) > 131072) throw new Error('Original corpus exceeds its 128 KiB text bound')
    signal.throwIfAborted()
    return this.#loaded = {view: this.#view(selected.version, root, space, rows), rows, predecessor}
  }
  async #current(version: number, signal: AbortSignal): Promise<void> {
    const current = await this.#access.state.get('retrieval', this.#corpus)
    signal.throwIfAborted()
    if (current.version !== version) throw new RetrievalRefusal('Corpus changed during retrieval; no mixed or stale page was returned')
  }
  async inspect(originalSignal: AbortSignal): Promise<CorpusView> {
    const signal = this.#signal(originalSignal), loaded = await this.#load(signal)
    await this.#current(loaded.view.version, signal); return loaded.view
  }
  async page(input: CorpusPageRequest, originalSignal: AbortSignal): Promise<CorpusPage> {
    const signal = this.#signal(originalSignal), held = immutable(input), loaded = await this.#load(signal)
    if (held.version !== loaded.view.version) throw new RetrievalRefusal('Corpus version conflict; restart paging from an explicitly refreshed selection')
    const after = held.after ?? 0, limit = held.limit ?? 16
    if (!Number.isSafeInteger(after) || after < 0 || after > loaded.rows.length || !Number.isSafeInteger(limit) || limit < 1 || limit > 64)
      throw new RetrievalRefusal('Page requires a valid ordinal and limit between 1 and 64')
    const items: CorpusPage['items'][number][] = []; let size = 0, next = after
    for (const row of loaded.rows.slice(after, after + limit)) {
      const length = bytes(row.passage.text)
      if (size + length > retrievalLimits.pageBytes) break
      size += length; next++
      items.push({passage: row.passage, source: row.source.$ref, contentHash: address(row.passage.text), indexed: row.vector !== undefined})
    }
    await this.#current(loaded.view.version, signal)
    return {corpus: loaded.view, items, next: next < loaded.rows.length ? next : null}
  }
  async update(input: CorpusUpdate, originalSignal: AbortSignal): Promise<CorpusView> {
    const signal = this.#signal(originalSignal), held = immutable(input)
    try {validateCorpusUpdate(held)} catch (error) {throw new RetrievalRefusal(error instanceof Error ? error.message : 'Invalid corpus update')}
    const previous = await this.#load(signal)
    if (previous.view.version !== held.version) throw new RetrievalRefusal('Corpus version conflict; inspect the current selection before updating it')
    const space = held.space === undefined ? previous.view.space : held.space, changed = address(space) !== address(previous.view.space)
    if (changed && previous.view.space !== null && !held.resetSpace) throw new RetrievalRefusal('Changing the selected embedding space requires explicit resetSpace:true; existing vectors would be discarded')
    const rows = new Map<string, Row>(previous.rows.map(row => [row.passage.id, changed ? {passage: row.passage, source: row.source} : row]))
    for (const id of held.remove ?? []) rows.delete(id)
    for (const item of held.upsert ?? []) {
      const previous = rows.get(item.passage.id), sameText = previous?.passage.text === item.passage.text
      if (item.vector !== undefined) {
        try {if (!space) throw new Error('A document vector requires an explicit selected space'); validateRetrievalVector(item.vector, space)}
        catch (error) {throw new RetrievalRefusal(error instanceof Error ? error.message : 'Invalid document vector')}
      }
      rows.set(item.passage.id, {passage: item.passage, source: reference(address(item.passage)),
        ...(item.vector !== undefined ? {vector: item.vector} : sameText && previous?.vector !== undefined ? {vector: previous.vector, ...(previous.vectorRef ? {vectorRef: previous.vectorRef} : {})} : {})})
    }
    const selected = [...rows.values()]
    try {this.#bounds(selected, space)} catch (error) {throw new RetrievalRefusal(error instanceof Error ? error.message : 'Invalid resulting corpus')}
    // Read-only no-op publication is distinct from deduplicating Control calls.
    const unchanged = !previous.predecessor && !changed && selected.length === previous.rows.length
      && selected.every((row, i) => address(row.passage) === previous.rows[i]!.source.$ref
        && (row.vector === previous.rows[i]!.vector || address(row.vector ?? null) === address(previous.rows[i]!.vector ?? null)))
    if (unchanged) {await this.#current(previous.view.version, signal); return previous.view}
    const entries: Entry[] = [], knownSources = new Set(previous.rows.map(row => row.source.$ref))
    for (const row of selected) {
      signal.throwIfAborted()
      if (!knownSources.has(row.source.$ref)) await this.#access.content.retain!(row.passage)
      let vector = row.vectorRef
      if (row.vector !== undefined && !vector) {
        const record: VectorRecord = {format: 'berry.retained-vector/1', contentHash: address(row.passage.text), space: space!, purpose: 'document', vector: row.vector}
        signal.throwIfAborted(); vector = reference(await this.#access.content.retain!(record))
      }
      entries.push({source: row.source, ...(vector ? {vector} : {})})
    }
    const snapshot: Snapshot = {format: 'berry.retained-index/2', scope: this.identity, space, entries}
    signal.throwIfAborted()
    const root = await this.#access.content.retain!(snapshot)
    signal.throwIfAborted()
    const committed = await this.#access.state.set('retrieval', this.#corpus, held.version, reference(root), signal)
    // Cancellation after commit cannot erase or negate accepted publication.
    const view = this.#view(committed.version, root, space, selected)
    if (!this.#lifetime.signal.aborted) this.#loaded = {view, predecessor: false,
      rows: selected.map((row, index) => ({...row, ...(entries[index]!.vector ? {vectorRef: entries[index]!.vector} : {})}))}
    return view
  }
  // Human administration uses the authenticated HostChannel, not an agent grant.
  // Both projections invoke this same owner and its existing State CAS.
  async read(signal: AbortSignal): Promise<Json> {return await this.inspect(signal) as Json}
  async send(value: Json, signal: AbortSignal): Promise<Json> {
    this.#signal(signal)
    if (!isObject(value) || !['page', 'update', 'search'].includes(String(value.action))) throw new RetrievalRefusal('Expected a page, update or search action')
    const {action, ...args} = value
    const binding = this.bindings.find(binding => binding.id === this.component + '.' + action)!
    if (!('tool' in binding)) throw new Error('Retrieval action has no finite binding')
    validateInput(binding.tool.definition, args)
    return (action === 'page' ? await this.page(args as CorpusPageRequest, signal)
      : action === 'update' ? await this.update(args as CorpusUpdate, signal) : await this.search(args as RetrievalQuery, signal)) as Json
  }
  async *subscribe(originalSignal: AbortSignal): AsyncIterable<Json> {
    const signal = this.#signal(originalSignal)
    if (this.#subscribers >= 4) throw new RetrievalRefusal('Retained index permits at most four concurrent observers')
    this.#subscribers++
    try {
      let observed: number | undefined
      for (;;) {
        const view = await this.inspect(signal)
        if (view.version !== observed) {observed = view.version; yield view as Json}
        await this.#clock.wait(1000, signal)
      }
    } finally {this.#subscribers--}
  }
  async search(input: RetrievalQuery, originalSignal: AbortSignal): Promise<RetrievalResult> {
    const signal = this.#signal(originalSignal), held = immutable(input), loaded = await this.#load(signal)
    if (held.version !== loaded.view.version) throw new RetrievalRefusal('Corpus version conflict; inspect before searching or embedding a new query')
    if (typeof held.query !== 'string' || !held.query.trim() || !held.query.isWellFormed() || bytes(held.query) > retrievalLimits.passageBytes) throw new RetrievalRefusal('Query must be nonempty well-formed Unicode within the UTF-8 byte bound')
    const limit = held.limit ?? 6
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 16) throw new RetrievalRefusal('Result limit must be between 1 and 16')
    let scores: number[], algorithm: string
    if (held.mode === 'semantic') {
      const space = loaded.view.space
      if (!space || held.space !== space.space) throw new RetrievalRefusal('Query space differs from the selected corpus; no provider or space substitution is permitted')
      if (loaded.view.missing) throw new RetrievalRefusal(`Semantic corpus is incomplete: ${loaded.view.missing} passages need indexing. No partial semantic result or lexical fallback was returned`)
      try {validateRetrievalVector(held.vector, space)} catch {throw new RetrievalRefusal('Query vector does not satisfy the corpus dimensions, normalization or magnitude')}
      const vector = held.vector!, norm = vector.reduce((sum, n) => Math.hypot(sum, n), 0)
      scores = loaded.rows.map(row => {
        const candidate = row.vector!, length = candidate.reduce((sum, n) => Math.hypot(sum, n), 0)
        return candidate.reduce((sum, n, index) => sum + (n / length) * (vector[index]! / norm), 0)
      }); algorithm = 'exact-cosine'
    } else if (held.mode === 'lexical') {
      if (held.vector !== undefined || held.space !== undefined) throw new RetrievalRefusal('Lexical queries must not contain a semantic vector or space')
      const tokens = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []
      const documents = loaded.rows.map(({passage}) => {
        const words = tokens(passage.text), counts = new Map<string, number>()
        for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1)
        return {length: words.length, counts}
      }), terms = [...new Set(tokens(held.query))]
      const average = documents.reduce((n, document) => n + document.length, 0) / (documents.length || 1)
      const frequency = new Map(terms.map(term => [term, documents.filter(document => document.counts.has(term)).length]))
      scores = documents.map(document => terms.reduce((score, term) => {
        const count = document.counts.get(term) ?? 0
        return score + (count ? Math.log(1 + (documents.length - frequency.get(term)! + 0.5) / (frequency.get(term)! + 0.5))
          * count * 2.2 / (count + 1.2 * (0.25 + 0.75 * document.length / average)) : 0)
      }, 0)); algorithm = 'bm25-unicode-v1'
    } else throw new RetrievalRefusal('An explicit supported ranking mode is required')
    const ranked = scores.map((score, index) => ({score, index})).filter(row => held.mode === 'semantic' || row.score > 0)
      .sort((a, b) => b.score - a.score || a.index - b.index)
    const hits: RetrievalResult['hits'][number][] = []; let size = 0
    for (const row of ranked.slice(0, limit)) {
      const source = loaded.rows[row.index]!, length = bytes(source.passage.text)
      if (size + length > retrievalLimits.resultBytes) break
      size += length
      hits.push({...source.passage, source: source.source.$ref, contentHash: address(source.passage.text), startByte: 0, endByte: length, score: row.score})
    }
    await this.#current(loaded.view.version, signal)
    return {corpus: loaded.view, mode: held.mode, algorithm, hits, omitted: ranked.length - hits.length, coverage: 'explicit-corpus'}
  }
}
