/**
 * A statechart interpreter in ~80 lines: hierarchy, orthogonal regions,
 * guards, entry/exit actions — and the one rule that pays for the whole
 * paradigm:
 *
 *   AN EVENT NOT DRAWN IN THE CURRENT STATE IS A FAULT, NEVER A NO-OP.
 *
 * Silence is how a caller comes to wait forever on something that already
 * decided not to happen.
 */

const path = (chart, id) => {
  // Walk from the root to the state, so a transition can bubble upward.
  const find = (node, name, trail) => {
    if (name === node.id) return [...trail, node]
    for (const child of Object.values(node.states ?? {})) {
      const hit = find(child, name, [...trail, node])
      if (hit) return hit
    }
    return null
  }
  return find(chart, id, []) ?? []
}

export class Chart {
  constructor(def) {
    this.def = def
    this.state = def.initial
    this.regions = new Map(Object.entries(def.regions ?? {}).map(([k, r]) => [k, r.initial]))
    this.log = []
  }

  /** Every transition drawn from the current state, including inherited ones. */
  drawn() {
    const out = new Set()
    for (const node of path(this.def, this.state)) for (const e of Object.keys(node.on ?? {})) out.add(e)
    for (const [name, region] of this.regions)
      for (const e of Object.keys(this.def.regions[name].states[region]?.on ?? {})) out.add(`${name}.${e}`)
    return [...out]
  }

  send(event, payload) {
    // A regional event first: orthogonal concerns advance independently.
    if (event.includes('.')) {
      const [name, e] = event.split('.')
      const region = this.def.regions?.[name]
      const here = region?.states[this.regions.get(name)]
      const next = here?.on?.[e]
      if (!next) return this.#refuse(event)
      this.regions.set(name, next)
      this.log.push(`${name}: ${here.id ?? ''} -${e}-> ${next}`)
      return this.snapshot()
    }

    // Hierarchy: the innermost state wins, but a parent's transition applies
    // to every child — one arrow instead of one per leaf.
    const chain = path(this.def, this.state).reverse()
    for (const node of chain) {
      const t = node.on?.[event]
      if (!t) continue
      const target = typeof t === 'string' ? { to: t } : t
      if (target.guard && !target.guard(payload)) continue
      const from = this.state
      this.#exit(from)
      this.state = target.to
      this.#enter(target.to)
      this.log.push(`${from} -${event}-> ${target.to}`)
      return this.snapshot()
    }
    return this.#refuse(event)
  }

  #refuse(event) {
    throw new Error(
      `"${event}" is not drawn in state "${this.state}" — lawful here: ${this.drawn().join(', ') || '(nothing)'}`,
    )
  }

  #enter(id) {
    for (const node of path(this.def, id)) node.entry?.(this)
  }
  #exit(id) {
    for (const node of path(this.def, id).reverse()) node.exit?.(this)
  }

  snapshot() {
    return { state: this.state, regions: Object.fromEntries(this.regions) }
  }
}

/** Berry's line lifecycle, drawn instead of implied. */
export const LINE = {
  id: 'line',
  initial: 'unborn',
  states: {
    unborn: { id: 'unborn', on: { spawn: 'live' } },
    live: {
      id: 'live',
      // Drawn on the PARENT: every child inherits it. This is the arrow that
      // a flat machine has to repeat once per leaf, and forget once.
      on: { kill: 'closing' },
      states: {
        waiting: { id: 'waiting', on: { mail: 'stepping' } },
        stepping: { id: 'stepping', on: { drained: 'waiting', call: 'syncing' } },
        syncing: { id: 'syncing', on: { returned: 'stepping', budget: 'stepping' } },
      },
    },
    closing: { id: 'closing', on: { mailboxDrained: 'closed' } },
    closed: { id: 'closed' },
  },
  regions: {
    obligation: {
      initial: 'free',
      states: { free: { id: 'free', on: { spawned: 'leashed' } }, leashed: { id: 'leashed', on: { exit: 'free' } } },
    },
  },
}
