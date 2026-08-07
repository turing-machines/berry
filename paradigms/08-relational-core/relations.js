/**
 * A miniature functional-relational core.
 *
 *   essential state  — relations, the minimum that cannot be derived
 *   essential logic  — views (derived relations) + constraints + pure fns
 *   accidental       — caches, declared as such, each with a rebuild
 *
 * The one law: IF IT CAN BE DERIVED, IT IS NOT STATE. A view is recomputed
 * on read here; making it incremental is an optimization you add later,
 * with the naive definition kept as the oracle.
 */

export class Relation {
  #rows = []
  constructor(name, key) {
    this.name = name
    this.key = key // a function row -> primary key
  }
  get rows() {
    return this.#rows
  }
  _insert(row) {
    const k = this.key(row)
    const i = this.#rows.findIndex((r) => this.key(r) === k)
    i === -1 ? this.#rows.push(Object.freeze(row)) : (this.#rows[i] = Object.freeze(row))
  }
  _delete(pred) {
    this.#rows = this.#rows.filter((r) => !pred(r))
  }
  where(pred) {
    return this.#rows.filter(pred)
  }
  find(k) {
    return this.#rows.find((r) => this.key(r) === k)
  }
}

export class World {
  constraints = []
  views = new Map()

  constructor(relations) {
    this.relations = relations
  }

  /** A VIEW is a pure function of the world. It is never assigned to. */
  view(name, fn) {
    this.views.set(name, fn)
    return this
  }

  /** A CONSTRAINT is a declaration. It is checked at every transaction. */
  constraint(text, fn) {
    this.constraints.push({ text, fn })
    return this
  }

  read(name) {
    const v = this.views.get(name)
    if (!v) throw new Error(`no view "${name}" — views: ${[...this.views.keys()].join(', ')}`)
    return v(this)
  }

  /**
   * The ONLY way state changes: a transaction. Every constraint runs after
   * the change and before it is visible — so an illegal world is never
   * observable, not even for one line of code.
   */
  transact(fn) {
    const snapshot = new Map([...Object.entries(this.relations)].map(([n, r]) => [n, [...r.rows]]))
    try {
      fn(this.relations)
      const broken = this.constraints.filter((c) => !c.fn(this))
      if (broken.length) throw new Error(`constraints violated: ${broken.map((b) => b.text).join('; ')}`)
    } catch (e) {
      for (const [n, rows] of snapshot) {
        this.relations[n]._delete(() => true)
        for (const r of rows) this.relations[n]._insert(r)
      }
      throw e
    }
  }
}

/**
 * A cache is ACCIDENTAL STATE — legitimate, but it must declare its own
 * rebuild, and a witness must prove the cache equals the rebuild. That
 * pair is what keeps an optimization from becoming a second truth.
 */
export const cached = (world, viewName) => {
  let memo = null
  return {
    get: () => (memo ??= world.read(viewName)),
    invalidate: () => (memo = null),
    rebuild: () => world.read(viewName),
    agrees() {
      return stable(this.get()) === stable(this.rebuild())
    },
  }
}

/** Maps and Sets stringify to `{}` — a comparison that always agrees is
 * worse than no comparison at all, because it looks like a check. */
const stable = (v) =>
  v instanceof Map
    ? `Map(${[...v].sort().map(([k, x]) => `${k}=${stable(x)}`).join(',')})`
    : v instanceof Set
      ? `Set(${[...v].sort().join(',')})`
      : JSON.stringify(v)
