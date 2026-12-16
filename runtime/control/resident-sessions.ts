import type {Receipt} from '../history/receipt.ts'
import {compareSessions, sessionPosition, type SessionFilter, type SessionPosition} from '../history/store.ts'
import type {Session} from './session/session.ts'
import {interrupted} from '../../utils/promise.ts'

type OrderedSession = Readonly<{position: SessionPosition; session: Session}>

export class ResidentSessions {
  readonly #sessions = new Map<string, Session>()
  readonly #observers = new Map<string, Set<(session: Session | null) => void>>()
  readonly admissions = new Map<string, Readonly<{receipt: Receipt; scope?: string; creator?: string}>>()

  get size() {return this.#sessions.size}
  get(id: string) {return this.#sessions.get(id)}
  values() {return this.#sessions.values()}

  // A parked observer owns no execution. Register before reading the saved
  // outcome so a brief activation between the read and the wait cannot be lost.
  async observe(id: string, signal: AbortSignal, finished: () => Promise<boolean>) {
    signal.throwIfAborted()
    const current = this.get(id)
    if (current) return current.handle
    const waiting = Promise.withResolvers<Session | null>()
    const observers = this.#observers.get(id) ?? new Set()
    this.#observers.set(id, observers)
    observers.add(waiting.resolve)
    try {
      const session = await interrupted(finished().then(done => done ? null : waiting.promise), signal)
      signal.throwIfAborted()
      return session?.handle ?? null
    } finally {
      observers.delete(waiting.resolve)
      if (!observers.size) this.#observers.delete(id)
    }
  }

  notify(id: string, session: Session | null) {
    for (const observer of this.#observers.get(id) ?? []) observer(session)
  }

  add(session: Session) {
    if (this.#sessions.has(session.id)) throw new Error('Session is already resident')
    this.#sessions.set(session.id, session)
    this.notify(session.id, session)
  }

  delete(id: string) {
    this.#sessions.delete(id)
  }

  // Volatile sessions are bounded by the host's resident slot capacity, so a
  // direct scan reads live status/timestamps with zero secondary index drift.
  matching(filter: SessionFilter): readonly OrderedSession[] | undefined {
    const sort = filter.sort ?? 'created'
    const bindings = filter.bindings ? new Set(filter.bindings) : undefined
    const rows: OrderedSession[] = []
    for (const session of this.#sessions.values()) {
      if (session.persist || session.access.scope !== filter.scope) continue
      if (filter.status && session.status !== filter.status) continue
      if (bindings && !bindings.has(session.primaryCall.binding)) continue
      if (filter.since !== undefined && session.createdAt < filter.since) continue
      if (filter.idPrefix !== undefined && !session.id.startsWith(filter.idPrefix)) continue
      const position = sessionPosition(session, sort)
      if (filter.after && compareSessions(position, filter.after) <= 0) continue
      rows.push({position, session})
    }
    if (!rows.length) return undefined
    rows.sort((a, b) => compareSessions(a.position, b.position))
    return rows
  }
}
