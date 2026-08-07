import { createHash } from 'node:crypto'

/**
 * The record: an ordered, append-only sequence of entries. It hides ONE
 * decision — how an entry is identified and how the sequence is walked.
 * Nothing here interprets an entry's meaning; that is the projections'
 * job, and keeping the two apart is the whole paradigm.
 */

/** A stable serialization: sorted keys, so equal content hashes equal. */
const canonical = (v) =>
  v === null || typeof v !== 'object'
    ? JSON.stringify(v)
    : Array.isArray(v)
      ? `[${v.map(canonical).join(',')}]`
      : `{${Object.keys(v)
          .sort()
          .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
          .join(',')}}`

export const address = (entry) => createHash('sha256').update(canonical(entry)).digest('hex').slice(0, 16)

export class Log {
  /** @type {readonly object[]} readonly to every holder — the wall is the type, not a rule */
  get entries() {
    return this.#entries
  }

  #entries = []
  #index = new Map()

  /**
   * Append a fact. Parents are explicit: parent[0] is the line this entry
   * continues, further parents are what it merged in. Content addressing
   * makes the return value the entry's permanent name.
   */
  append(type, payload, by, parents = []) {
    const seq = this.#entries.length
    const body = { type, payload, by, parents, seq }
    const hash = address(body)
    const entry = Object.freeze({ ...body, hash })
    this.#entries.push(entry)
    this.#index.set(hash, seq)
    return entry
  }

  get(hash) {
    const i = this.#index.get(hash)
    return i === undefined ? undefined : this.#entries[i]
  }

  indexOf(hash) {
    return this.#index.get(hash)
  }

  /**
   * THE walk: first parents only, newest first. A merged-in branch
   * contributes content to the record but never to this line's own path.
   * One walk per question — a second walk answering the same question is
   * how two readers come to disagree about the same log.
   */
  *trajectory(from) {
    let at = from ?? this.#entries.at(-1)?.hash
    const seen = new Set()
    while (at && !seen.has(at)) {
      seen.add(at)
      const e = this.get(at)
      if (!e) return
      yield e
      at = e.parents[0]
    }
  }
}
