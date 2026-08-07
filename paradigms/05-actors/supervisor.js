/**
 * The supervisor: an actor whose only job is deciding what a death means.
 * Nothing here knows what the children DO — that is the point. A
 * supervisor with business logic in it is a worker with extra authority.
 *
 * The three OTP strategies, plus the rule everyone forgets: restart
 * INTENSITY. A supervisor that restarts forever turns a permanent fault
 * into a busy loop that looks alive on every dashboard.
 */
export const STRATEGIES = ['one-for-one', 'one-for-all', 'rest-for-one']

export class Supervisor {
  /**
   * @param {object} o
   * @param {'one-for-one'|'one-for-all'|'rest-for-one'} o.strategy
   * @param {number} o.maxRestarts within the window, before escalating
   * @param {number} o.window in logical ticks
   */
  constructor(system, { strategy = 'one-for-one', maxRestarts = 3, window = 10 } = {}) {
    if (!STRATEGIES.includes(strategy)) throw new Error(`unknown strategy "${strategy}" — one of: ${STRATEGIES.join(', ')}`)
    this.system = system
    this.strategy = strategy
    this.maxRestarts = maxRestarts
    this.window = window
    this.children = [] // ORDER MATTERS: rest-for-one reads it
    this.restarts = []
    this.escalated = null
    this.tick = 0
    system.supervisor = (name, reason) => this.onDeath(name, reason)
  }

  /** A child spec is DATA — the handler plus its birth state, so a restart is a rebirth. */
  child(name, handler, state) {
    this.children.push({ name, handler, state })
    this.system.spawn(name, handler, structuredClone(state))
    return name
  }

  onDeath(name, reason) {
    this.tick++
    this.restarts = this.restarts.filter((t) => this.tick - t < this.window)
    if (this.restarts.length >= this.maxRestarts) {
      // ESCALATE: this level cannot fix it; the fault is above me.
      this.escalated = { name, reason: String(reason?.message ?? reason), after: this.restarts.length }
      return
    }
    this.restarts.push(this.tick)

    const i = this.children.findIndex((c) => c.name === name)
    const doomed =
      this.strategy === 'one-for-one'
        ? [i]
        : this.strategy === 'one-for-all'
          ? this.children.map((_, j) => j)
          : this.children.map((_, j) => j).filter((j) => j >= i)

    for (const j of doomed) {
      const spec = this.children[j]
      this.system.actors.get(spec.name)?.alive === true && (this.system.actors.get(spec.name).alive = false)
      // A restart is a REBIRTH from the spec, never a resume of the corpse:
      // the state that killed it must not be the state it wakes up in.
      this.system.spawn(spec.name, spec.handler, structuredClone(spec.state))
    }
  }
}
