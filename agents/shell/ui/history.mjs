export const HISTORY_PREFETCH_PAGES = 3
const HISTORY_PAGE_EVENTS = 50
const HISTORY_TYPES = ['io.input', 'io.output', 'call.input', 'call.outcome', 'tool.call', 'tool.result', 'model.proposal']

export function isCommand(binding) {
  return binding === 'computer.exec' || binding === 'computer.write_stdin'
}

function isRef(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v) && typeof v.$ref === 'string' && Object.keys(v).length === 1)
}

export async function readField(history, sessionId, entry, field, signal) {
  const value = field === 'outcome' ? entry.outcome.value : entry[field]
  if (!isRef(value)) return value
  try {return await history.readValue({sessionId, position: entry.position, ref: value.$ref}, signal)}
  catch {signal.throwIfAborted(); return value}
}

// Chat opens one Runtime page. The inspector requests a bounded excerpt.
async function fetchHistoryPage(sdk, history, sessionId, primaryCall, query, signal, maxPages) {
  const snapshot = await sdk.HistorySnapshot.open(history, {sessionId, ...query, types: HISTORY_TYPES, primaryPortsOnly: true}, signal)
  let next, newestPosition, collected = 0, slices = 0
  const entries = []
  for await (const page of snapshot) {
    newestPosition ??= page.entries[0]?.position
    for (let entry of page.entries) {
      let field
      if (entry.call === primaryCall) {
        if (entry.type === 'io.input' || entry.type === 'io.output') field = 'content'
        else if (entry.type === 'call.input' && entry.input != null) field = 'input'
        else continue
      } else if (entry.type === 'call.outcome' || entry.type === 'call.input' && entry.name) {
        // A reopened pane needs the lifetime of internal work, never its payload.
        entries.push({type: entry.type, call: entry.call, parent: entry.parent, name: entry.name})
        continue
      } else if (entry.type === 'model.proposal') {
        entries.push(entry)
        continue
      } else if (entry.type === 'tool.call') {
        if (!entry.binding) continue
        field = 'input'
      } else if (entry.type === 'tool.result' && entry.outcome) {
        if (entry.outcome.status !== 'completed') field = 'outcome'
      } else continue
      if (isRef(field === 'outcome' ? entry.outcome.value : entry[field])) {
        const value = await readField(history, sessionId, entry, field, signal)
        entry = {...entry, [field]: field === 'outcome' ? {...entry.outcome, value} : value}
      }
      if (entry.outcome && isRef(entry.outcome.value)) entry = {...entry}
      entries.push(entry)
      collected++
    }
    next = page.next
    if (++slices >= maxPages || collected >= HISTORY_PAGE_EVENTS) break
  }
  if (query.order === 'desc') entries.reverse()
  return {entries, next, newestPosition, revision: snapshot.first.revision}
}

// Project chronological raw History entries across ALL loaded pages together
// so a tool.call on an older page always pairs with its tool.result on a newer page.
export function* projectRawEntries(entries, primaryCall) {
  const proposedNames = new Map()
  const callMeta = new Map()
  for (const entry of entries) {
    if (entry.call === primaryCall) {
      if (entry.type === 'io.input') yield {type: 'input', position: entry.position, value: entry.content}
      else if (entry.type === 'io.output') yield {type: 'output', position: entry.position, value: entry.content}
      else if (entry.type === 'call.input' && entry.input != null) yield {type: 'input', position: entry.position, value: entry.input}
      continue
    }
    if (entry.type === 'call.input' || entry.type === 'call.outcome') {
      yield {type: 'activity', value: {call: entry.call, parent: entry.parent, name: entry.name, phase: entry.type === 'call.input' ? 'started' : 'finished'}}
      continue
    }
    if (entry.type === 'model.proposal' && typeof entry.parent === 'string' && Array.isArray(entry.proposals)) {
      const q = proposedNames.get(entry.parent) ?? []
      for (const pr of entry.proposals) if (pr && typeof pr.binding === 'string') q.push(pr.binding)
      if (q.length) proposedNames.set(entry.parent, q)
      continue
    }
    if (entry.type === 'tool.call') {
      const binding = typeof entry.binding === 'string' ? entry.binding : ''
      if (!binding) continue
      const parent = typeof entry.parent === 'string' ? entry.parent : null
      const queued = parent ? proposedNames.get(parent)?.shift() : undefined
      const name = queued && queued !== binding ? queued : undefined
      const startedAt = typeof entry.startedAt === 'number' ? entry.startedAt : undefined
      callMeta.set(entry.call, {binding, name, startedAt, parent})
      yield {
        type: 'activity',
        position: entry.position,
        value: {call: entry.call, parent, binding, ...(name && {name}), tool: true, phase: 'started', ...(startedAt !== undefined && {startedAt}), ...(entry.input !== undefined && {input: entry.input})},
      }
      continue
    }
    if (entry.type === 'tool.result' && entry.outcome) {
      const meta = callMeta.get(entry.call)
      const binding = meta?.binding || (typeof entry.binding === 'string' ? entry.binding : '')
      if (!binding) continue
      const parent = meta?.parent ?? (typeof entry.parent === 'string' ? entry.parent : null)
      const endedAt = typeof entry.endedAt === 'number' ? entry.endedAt : undefined
      const durationMs = meta?.startedAt !== undefined && endedAt !== undefined ? Math.max(0, endedAt - meta.startedAt) : undefined
      yield {
        type: 'activity',
        position: entry.position,
        value: {
          call: entry.call, parent, binding, ...(meta?.name && {name: meta.name}),
          tool: true, phase: 'finished', ...(durationMs !== undefined && {durationMs}), status: entry.outcome.status,
          outcome: entry.outcome,
        },
      }
    }
  }
}


// A window is contiguous within each pinned cursor chain. Pages are kept
// newest first so prefetching older pages never moves the live boundary.
export class HistoryWindow {
  #pages = []
  #read
  #receipt
  #unpaired = new Map()
  before
  after = null
  head = null

  constructor(sdk, api, sessionId, primaryCall, maxPages = 1) {
    this.#read = (query, signal) => fetchHistoryPage(sdk, api.history, sessionId, primaryCall, query, signal, maxPages)
    this.#receipt = (entry, signal) => readField(api.history, sessionId, entry, 'outcome', signal)
  }

  // A seek can load either endpoint first. Keep only the receipt fields used
  // by the transcript, without retaining file contents or terminal screens.
  async #pairs(entries, signal) {
    const changes = new Map()
    for (const entry of entries) {
      if (!(entry.binding || entry.outcome)) continue
      const other = changes.has(entry.call) ? changes.get(entry.call) : this.#unpaired.get(entry.call)
      if (!other) {changes.set(entry.call, entry); continue}
      changes.set(entry.call, null)
      const start = entry.outcome ? other : entry, end = entry.outcome ? entry : other
      const command = isCommand(start.binding)
      const read = start.binding === 'files.read_text'
      if (!command && !read && start.binding !== 'files.edit' && start.binding !== 'terminal.open') continue
      // A retained admission can meet its receipt again after eviction and reverse scrolling.
      changes.set(entry.call, start)
      if (end.outcome?.status === 'completed' && isRef(end.outcome.value)) {
        const receipt = await this.#receipt(end, signal)
        const value = command ? {exitCode: receipt?.exitCode, signal: receipt?.signal, timedOut: receipt?.timedOut}
          : read ? {offset: receipt?.offset, next: receipt?.next, total_lines: receipt?.total_lines}
          : start.binding === 'terminal.open' ? {terminal_id: receipt?.terminal_id} : receipt
        end.outcome = {...end.outcome, value}
      }
    }
    signal.throwIfAborted()
    return changes
  }
  #applyPairs(changes) {
    for (const [call, entry] of changes) {
      if (entry) this.#unpaired.set(call, entry)
      else this.#unpaired.delete(call)
    }
  }
  get size() {return this.#pages.length}

  *entries() {
    for (let i = this.size - 1; i >= 0; i--) yield* this.#pages[i]
  }

  copyFrom(window) {
    this.#pages = window.#pages.slice()
    this.#unpaired = new Map(window.#unpaired)
    this.before = window.before
    this.after = window.after
    this.head = window.head
  }

  // Keep the visible blocks and their neighbours. Resume at the first discarded
  // source entry when the reader changes direction.
  trim(older, guard) {
    if (!guard || this.size <= HISTORY_PREFETCH_PAGES) return
    const i = this.#pages.findIndex(page => page.some(entry => entry.position === guard))
    if (i < 0) return
    const removed = older ? this.#pages.splice(0, Math.max(0, i - HISTORY_PREFETCH_PAGES)).reverse() : this.#pages.splice(i + 1 + HISTORY_PREFETCH_PAGES)
    let from
    for (const page of removed) {
      from ??= (older ? page[0] : page.at(-1))?.position
      for (const entry of page) {
        if (this.#unpaired.get(entry.call) === entry) this.#unpaired.delete(entry.call)
      }
    }
    if (from) {
      if (older) this.after = {from}
      else this.before = {from}
    }
  }

  async open(position, signal, beginning = false) {
    if (beginning) {
      const page = await this.#read({}, signal)
      this.#pages.push(page.entries)
      this.before = null
      this.after = page.next && {cursor: page.next}
      this.#applyPairs(await this.#pairs(page.entries, signal))
      return page.revision
    }
    const [older, newer] = await Promise.all([
      this.#read(position ? {from: position, order: 'desc'} : {order: 'desc'}, signal),
      position && this.#read({from: position}, signal),
    ])
    this.before = older.next && {cursor: older.next}
    this.head = older.newestPosition
    if (newer) {
      this.after = newer.next && {cursor: newer.next}
      this.#pages.push(newer.entries, older.entries.filter(entry => entry.position !== position))
    } else this.#pages.push(older.entries)
    this.#applyPairs(await this.#pairs(this.entries(), signal))
    return older.revision
  }

  async extend(older, signal) {
    const cursor = older ? this.before : this.after
    if (!cursor) return false
    const page = await this.#read(older ? {...cursor, order: 'desc'} : cursor, signal)
    signal.throwIfAborted()
    if (cursor !== (older ? this.before : this.after)) return false
    const pairs = await this.#pairs(page.entries, signal)
    signal.throwIfAborted()
    if (cursor !== (older ? this.before : this.after)) return false
    this.#applyPairs(pairs)
    if (older) {
      this.head ??= page.newestPosition
      this.before = page.next && {cursor: page.next}
      this.#pages.push(page.entries)
    } else {
      this.after = page.next && {cursor: page.next}
      this.#pages.unshift(page.entries)
    }
    return true
  }

  clear() {
    this.before = this.after = null
    this.#unpaired.clear()
    this.#pages.length = 0
  }
}
