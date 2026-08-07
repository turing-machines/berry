/**
 * An actor: private state, a mailbox, an address. The only contact is a
 * message; the only concurrency guarantee is that the handler is never
 * re-entered. Everything else in the actor paradigm is built on those two
 * sentences.
 */
export class Actor {
  #mailbox = []
  #draining = false

  constructor(name, handler, system, state) {
    this.name = name
    this.state = state
    this.handler = handler
    this.system = system
    this.alive = true
    this.deaths = 0
  }

  /** Non-blocking: the send returns at once; delivery is the loop's job. */
  send(message, from = 'system') {
    if (!this.alive) return false
    this.#mailbox.push({ message, from })
    void this.#drain()
    return true
  }

  async #drain() {
    if (this.#draining) return // one message at a time — the whole locking story
    this.#draining = true
    try {
      while (this.#mailbox.length && this.alive) {
        const { message, from } = this.#mailbox.shift()
        try {
          this.state = await this.handler(this.state, message, {
            self: this.name,
            from,
            send: (to, m) => this.system.send(to, m, this.name),
            spawn: (n, h, s) => this.system.spawn(n, h, s),
          })
        } catch (reason) {
          // LET IT CRASH: the actor does not defend itself. It dies, and
          // the decision about what happens next belongs to its parent.
          this.alive = false
          this.deaths++
          this.system.died(this.name, reason)
        }
      }
    } finally {
      this.#draining = false
    }
  }

  get pending() {
    return this.#mailbox.length
  }
}

/** The address table. An actor is reachable by NAME, never by reference. */
export class System {
  actors = new Map()
  exits = []

  spawn(name, handler, state) {
    const a = new Actor(name, handler, this, state)
    this.actors.set(name, a)
    return name
  }

  send(to, message, from) {
    const a = this.actors.get(to)
    if (!a?.alive) {
      this.exits.push({ kind: 'undeliverable', to, from })
      return false
    }
    return a.send(message, from)
  }

  died(name, reason) {
    this.exits.push({ kind: 'exit', name, reason: String(reason?.message ?? reason) })
    this.supervisor?.(name, reason)
  }

  /** Quiescence: every mailbox empty. In a simulator this is the clock. */
  async settled() {
    for (let i = 0; i < 1000; i++) {
      await new Promise((r) => setImmediate(r))
      if ([...this.actors.values()].every((a) => !a.alive || a.pending === 0)) return
    }
    throw new Error('system never settled')
  }
}
