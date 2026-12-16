import {SessionAuthority} from './session/authority.ts'
import {primaryCallId} from './call/id.ts'
import {mergeOrdered} from '../history/ordered-index.ts'
import {configurationFromCheckpoint, type SessionConfiguration} from './session/model-slots.ts'
import {Session, type SessionHandle, type SessionObservation} from './session/session.ts'
import {frameDelegation, sessionPosition, type FrameKey, type SessionPosition} from '../history/store.ts'
import type {FileReader} from '../memory/file.ts'
import {Content} from '../memory/content.ts'
import {name} from '../history/name.ts'
import {scopedName} from '../history/scoped-name.ts'
import {type History} from '../history/history.ts'
import {PermissionDenied} from '../permissions/permissions.ts'
import {HistoryExpired} from '../history/history-expired.ts'
import {ObservationRefused} from './observation-refused.ts'
import {contentQuerySchema, historyEntryTypes, historyPageOptionsSchema, type HistoryPageOptions, type ReadHistory} from './history-page.ts'
import type {ContentQuery} from './history-entry.ts'
import {searchContract, type HistorySearch, type SearchQuery} from './history-search.ts'
import type {ResidentSessions} from './resident-sessions.ts'
import {Contract} from '../linking/contract.ts'
import {InvalidCallInput} from '../linking/invalid-call-input.ts'
import {capture, type Value} from '../memory/value.ts'
import {compareSessionSummaries, sessionQuerySchema, type SessionPage, type SessionQuery} from './session-page.ts'
import type {SessionSummary} from './session/summary.ts'
import {interrupted} from '../../utils/promise.ts'

export type HistoryQueries = Readonly<{read: ReadHistory; search?: HistorySearch}>
export type BindingLabels = (bindings: readonly string[], signal: AbortSignal) => Promise<ReadonlyMap<string, string>>

type Scope = string | ((session: string) => string)

// Authorize and read from the same immutable arguments. 32 KiB covers even
// eight maximally escaped session names or a position and its session name.
function select<T>(validate: (input: Value) => Value) {
  return (request: unknown): T => {
    let input: Value
    try {input = capture(request, 32 * 1024)}
    catch (cause) {throw new InvalidCallInput('Supply a plain JSON query of at most 32 KiB, without cycles or accessors.', {cause})}
    return validate(input) as T
  }
}

const sessionQuery = select<SessionQuery>(Contract.inputValidator(sessionQuerySchema))
const historyOptions = select<HistoryPageOptions>(Contract.inputValidator({...historyPageOptionsSchema,
  properties: {...historyPageOptionsSchema.properties, published: {const: true}, afterRevision: {type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER},
    types: {type: 'array', minItems: 1, maxItems: historyEntryTypes.length, uniqueItems: true, items: {enum: historyEntryTypes}},
    primaryPortsOnly: {const: true}},
  allOf: ['from', 'cursor', 'order'].map(key => ({not: {required: [key, 'afterRevision']}}))}))
const contentQuery = select<ContentQuery>(Contract.inputValidator(contentQuerySchema))
const searchQuery = select<SearchQuery>(searchContract.input)

// Reads borrow an optional live set and already opened History. A stopped
// runtime supplies only its retained storage and original authorization scope.
export class SessionCatalog {
  readonly runtime: Readonly<{id: string}>
  readonly #catalogGeneration: string
  readonly #history: History | undefined
  readonly #sessions: ResidentSessions | undefined
  readonly #attachments = new WeakMap<SessionHandle, Session>()
  readonly #queries: HistoryQueries | undefined
  readonly #describeBindings: BindingLabels | undefined

  constructor(runtime: string, generation: string, history?: History, residents?: ResidentSessions, _log?: unknown, queries?: HistoryQueries, describeBindings?: BindingLabels) {
    if (history && history.runtimeId !== runtime) throw new Error('Session catalog is outside its History scope')
    this.runtime = Object.freeze({id: runtime})
    this.#catalogGeneration = scopedName(runtime, generation)
    this.#history = history
    this.#sessions = residents
    this.#queries = queries
    this.#describeBindings = describeBindings
  }

  async list(scope: string, query: SessionQuery, signal: AbortSignal): Promise<SessionPage> {
    signal.throwIfAborted()
    const {after, persist, sort = 'created', limit = 25, ...criteria} = sessionQuery(query)
    if (criteria.idPrefix !== undefined) {
      try {name(criteria.idPrefix)}
      catch (cause) {throw new InvalidCallInput('Invalid session ID prefix', {cause})}
    }
    name(scope)
    // Membership is a set. Its order cannot invalidate a continuation.
    if (criteria.bindings) criteria.bindings = criteria.bindings.toSorted()
    let tag: string | undefined
    const cursor = (position: SessionPosition) => {
      // The query and both names already crossed their own size boundaries.
      tag ??= new Content([this.#catalogGeneration, scope, persist ?? null, sort, criteria], Number.MAX_SAFE_INTEGER).ref
      // Names exclude NUL. Raw bytes fit the cursor even for escaped names.
      return Buffer.from([tag, position.time, position.id].join('\0')).toString('base64url')
    }
    let position: SessionPosition | undefined
    if (after !== undefined) {
      try {
        const [, stamp, id] = Buffer.from(after, 'base64url').toString().split('\0')
        const time = Number(stamp)
        position = {time, id: name(id)}
        if (!Number.isSafeInteger(time) || time < (sort === 'updated' ? -1 : 0) || cursor(position) !== after) throw new Error()
      } catch {throw new ObservationRefused('Session cursor belongs to another scope, filter or runtime generation', 'INVALID_POSITION')}
    }
    const count = Math.min(limit, this.#history?.limits.entries ?? limit)
    const filter = {scope, ...criteria, sort, ...(position && {after: position})}
    const stored = persist !== false && this.#history && filter.bindings?.length !== 0 ? await this.#history.sessions(filter, count, signal) : undefined
    const pages: Iterable<SessionSummary>[] = []
    if (stored) pages.push(stored.items.map(head => ({...head, persist: true})))
    if (persist !== true && this.#sessions) {
      const matching = this.#sessions.matching(filter)
      if (matching) {
        const limitRows = count + 1
        pages.push((function* () {
          let remaining = limitRows
          for (const row of matching) {
            yield row.session.summary
            if (--remaining === 0) break
          }
        })())
      }
    }
    const items: SessionSummary[] = []
    let more = stored?.more
    for (const row of mergeOrdered(pages, (a, b) => compareSessionSummaries(a, b, sort))) {
      if (items.length === count) {more = true; break}
      items.push(row)
    }
    const last = items.at(-1)
    signal.throwIfAborted()
    if (this.#describeBindings && items.length) {
      const bindings = [...new Set(items.flatMap(item => item.binding ? [item.binding] : []))]
      if (bindings.length) {
        const labels = await this.#describeBindings(bindings, signal)
        for (let i = 0; i < items.length; i++) {
          const item = items[i]!, agent = item.binding ? labels.get(item.binding) : undefined
          if (agent) items[i] = Object.freeze({...item, agent})
        }
      }
    }
    return {items, next: more && last ? cursor(sessionPosition(last, sort)) : null}
  }

  // An admitted stream may finish draining after its dispatcher slot is
  // released. Only a handle issued by this catalog pins that session.
  attach(session: Session) {
    const handle = session.handle
    if (!session.persist) this.#attachments.set(handle, session)
    return handle
  }

  async #access(id: string, signal?: AbortSignal, retained?: 'session' | 'call', attachment?: SessionHandle | null) {
    signal?.throwIfAborted()
    const pinned = attachment && this.#attachments.get(attachment)
    const resident = pinned?.id === id ? pinned : this.#sessions?.get(id)
    const active = resident?.access ?? this.#sessions?.admissions.get(id)
    if (active && !(retained && resident?.persist))
      return {scope: active.scope, creator: active.creator, persist: resident?.persist ?? false, resident, checkpoint: undefined, expired: undefined}
    try {
      // When requested, the primary Call shares the grant's accepted revision.
      const keys: FrameKey[] = [{entity: 'session', id}]
      if (retained === 'call') keys.push({entity: 'call', id: primaryCallId(id)})
      const checkpoint = await this.#history?.checkpoint({kind: 'session', id}, keys.length, keys, signal)
      return {...frameDelegation(checkpoint?.frames.find(frame => frame.entity === 'session')), persist: !!this.#history, resident, checkpoint, expired: undefined}
    } catch (error) {
      if (!(error instanceof HistoryExpired)) throw error
      return {scope: error.scope, creator: undefined, persist: true, resident, checkpoint: undefined, expired: error}
    }
  }

  // A standalone repeat executes a nested binding. The operator still
  // enters through the original public program and its current grant.
  async branchEntry(scope: string, source: string, destination: string, signal: AbortSignal) {
    const history = this.#history
    if (!history) throw new InvalidCallInput('Only durable sessions have historical checkpoints.')
    const journal = {kind: 'session' as const, id: destination}
    let receipt = await history.admissionReceipt(journal, signal)
    if (!receipt) journal.id = source
    const access = await this.#checked(scope, journal.id, signal)
    if (access.expired) throw access.expired
    if (!access.persist) throw new InvalidCallInput('Only durable sessions have historical checkpoints.')
    receipt ??= await history.admissionReceipt(journal, signal)
    const request = receipt?.input && (await history.contentByRef(journal, [receipt.input], signal)).get(receipt.input)?.value
    if (!request || typeof request !== 'object' || !('binding' in request) || typeof request.binding !== 'string')
      throw new ObservationRefused('The original admission is unavailable')
    return request.binding
  }

  async owner(id: string, signal?: AbortSignal): Promise<string> {
    const {scope} = await this.#access(id, signal)
    return SessionAuthority.scope(scope)
  }

  // Trusted host reads and a routine reading itself already own the session.
  // Every delegated read supplies the original scope, even on a stopped host.
  async read(scope: string | null, id: string, signal?: AbortSignal, include?: 'model')
    : Promise<SessionObservation & Pick<SessionConfiguration, 'model' | 'config'>> {
    const access = await this.#checked(scope, id, signal, 'call')
    if (access.expired) throw access.expired
    signal?.throwIfAborted()
    const local = access.resident?.observation
    // A successor can acquire durable custody on another worker. Only the
    // resident owner of this accepted revision may serve its in-memory view.
    const retained = access.checkpoint && this.#history && (local?.generation !== access.checkpoint.generation || local.revision !== access.checkpoint.revision)
      ? await Session.observeCheckpoint(id, this.#history, access.checkpoint, signal) : undefined
    const observation = retained?.observation ?? local
    if (!observation) throw new ObservationRefused('This temporary session has ended and is no longer active.', 'SESSION_INACTIVE')
    const selected = include === 'model' ? (retained ? configurationFromCheckpoint(retained.saved) : access.resident?.configuration) : undefined
    const {binding} = observation.call
    const agent = this.#describeBindings && binding
      ? (await this.#describeBindings([binding], signal ?? new AbortController().signal)).get(binding) : undefined
    if (!selected && !agent) return observation
    return Object.freeze({...observation, ...(agent && {agent}),
      ...(selected?.model && {model: selected.model}), ...(selected?.config && {config: selected.config})})
  }

  async history(scope: Scope, session: string, options: HistoryPageOptions, signal: AbortSignal, attachment?: SessionHandle | null) {
    signal.throwIfAborted()
    const query = {...historyOptions(options), sessionId: name(session)}
    const owner = typeof scope === 'string' ? scope : scope(query.sessionId)
    const source = await this.#retained(owner, query.sessionId, signal, attachment)
    return source.read(source, query, signal)
  }

  get searchable(): boolean {return this.#queries?.search !== undefined}

  async search(scope: Scope, request: SearchQuery, signal: AbortSignal) {
    signal.throwIfAborted()
    const query = searchQuery(request)
    if (!this.#queries?.search) throw new ObservationRefused('History search requires a supplied implementation')
    const scopes = new Map(query.sessionIds.map(id => [id, typeof scope === 'string' ? scope : scope(id)]))
    const scopeOf = (id: string) => {
      const selected = scopes.get(id)
      if (selected === undefined) throw new PermissionDenied('Session is outside the selected search')
      return selected
    }
    // Check every selected source before disclosing the query to the supplier.
    for (const [id, owner] of scopes) await this.#retained(owner, id, signal)
    signal.throwIfAborted()
    const lease = new AbortController()
    const lifetime = AbortSignal.any([signal, lease.signal])
    try {
      const result = await interrupted(this.#queries.search({
        readEntries: (session, page, s) => this.history(scopeOf, session, page, AbortSignal.any([lifetime, s])),
        readValue: (q, s) => this.content(scopeOf, q, AbortSignal.any([lifetime, s])),
      }, query, lifetime), lifetime)
      signal.throwIfAborted()
      return result
    } finally {lease.abort()}
  }

  async content(scope: Scope, request: ContentQuery, signal: AbortSignal, attachment?: SessionHandle | null, publishedHistoryOnly?: true) {
    signal.throwIfAborted()
    const query = contentQuery(request), owner = typeof scope === 'string' ? scope : scope(query.sessionId)
    const source = await this.#retained(owner, query.sessionId, signal, attachment, publishedHistoryOnly)
    return source.read(source, query, signal)
  }

  async file(scope: Scope, request: ContentQuery, signal: AbortSignal, authorize: () => void, publishedHistoryOnly?: true): Promise<FileReader> {
    signal.throwIfAborted()
    const query = contentQuery(request), owner = typeof scope === 'string' ? scope : scope(query.sessionId)
    const source = await this.#retained(owner, query.sessionId, signal, undefined, publishedHistoryOnly)
    return source.read(source, query, signal, authorize)
  }

  async #retained(scope: Scope, session: string, signal: AbortSignal, attachment?: SessionHandle | null, publishedHistoryOnly?: true) {
    const owner = typeof scope === 'string' ? scope : scope(session)
    const {persist, resident, checkpoint} = await this.#checked(owner, session, signal, undefined, attachment)
    const history = resident?.readable ?? (persist ? this.#history : undefined)
    if (!history || !this.#queries)
      throw new ObservationRefused('Readable history is unavailable for this session')
    return {history, checkpoint, read: this.#queries.read, publishedHistoryOnly}
  }

  async check(scope: string | null, session: string, signal?: AbortSignal, retained?: 'session', attachment?: SessionHandle | null) {
    const {scope: owner, creator, persist, checkpoint, expired} = await this.#checked(scope, session, signal, retained, attachment)
    return {scope: owner, creator, persist, checkpoint, expired}
  }

  async #checked(scope: string | null, session: string, signal?: AbortSignal, retained?: 'session' | 'call', attachment?: SessionHandle | null) {
    const access = await this.#access(session, signal, retained, attachment)
    if (!access.resident && !access.expired && !access.checkpoint?.revision && !access.scope)
      throw new ObservationRefused('Session "' + session + '" was not found on this runtime.', 'SESSION_NOT_FOUND')
    if (scope !== null && (!access.scope || access.scope !== scope)) throw new PermissionDenied('Session is outside the delegated scope')
    return access
  }
}
