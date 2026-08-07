import { createHash } from 'node:crypto'

/**
 * Content addressing. Two layers, kept strictly apart:
 *
 *   address = hash(content)   immutable, global, verifiable
 *   name   -> address         mutable, local, human
 *
 * Every bug in this family is a name being used as an identity. The two
 * resolvers at the bottom of this file exist so a caller must SAY which
 * question it is asking.
 */

/**
 * THE canonical form. `JSON.stringify` is not one: key order changes the
 * bytes without changing the meaning, and then "equal content, equal
 * address" silently stops holding. One function, used everywhere.
 */
export const canonical = (v) => {
  if (v === undefined) throw new Error('undefined has no canonical form — say null')
  if (v === null || typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') return JSON.stringify(v)
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  return `{${Object.keys(v)
    .sort()
    .filter((k) => v[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
    .join(',')}}`
}

export const address = (content) => `#${createHash('sha256').update(canonical(content)).digest('hex').slice(0, 20)}`

export class Store {
  #byAddress = new Map()
  #names = new Map()

  /** Put content. Idempotent by construction: same bytes, same address. */
  put(content) {
    const at = address(content)
    if (!this.#byAddress.has(at)) this.#byAddress.set(at, Object.freeze(content))
    return at
  }

  /** Get, with verification — a store that trusts its own bytes is not one. */
  get(at) {
    const content = this.#byAddress.get(at)
    if (content === undefined) return undefined
    if (address(content) !== at) throw new Error(`TAMPERED: ${at} no longer hashes to itself`)
    return content
  }

  /** A merkle node: its address commits to its children's addresses too. */
  node(payload, children = []) {
    for (const c of children) if (!this.#byAddress.has(c)) throw new Error(`dangling child ${c}`)
    return this.put({ payload, children })
  }

  /** THE NAME LAYER — mutable, cheap, and never an identity. */
  bind(name, at) {
    if (!this.#byAddress.has(at)) throw new Error(`nothing at ${at} to name`)
    this.#names.set(name, at)
    return `${name} → ${at}`
  }

  /** "What does this name MEAN right now?" — follows the name layer. */
  meaning(name) {
    const at = this.#names.get(name)
    return at ? this.get(at) : undefined
  }

  /** "What is at this exact address?" — never follows anything. */
  pinned(at) {
    return this.get(at)
  }

  /** Walk a merkle DAG, verifying every step. Tamper anywhere shows here. */
  *walk(at) {
    const stack = [at]
    const seen = new Set()
    while (stack.length) {
      const cur = stack.pop()
      if (seen.has(cur)) continue
      seen.add(cur)
      const node = this.get(cur)
      if (!node) continue
      yield [cur, node]
      stack.push(...(node.children ?? []))
    }
  }

  get size() {
    return this.#byAddress.size
  }

  /** For the tamper witness only: a store you can corrupt is a store you can test. */
  _corrupt(at, content) {
    this.#byAddress.set(at, content)
  }
}
