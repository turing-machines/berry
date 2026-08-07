/**
 * A deterministic simulator. It owns the four things that otherwise make a
 * system unreplayable: randomness, time, scheduling, and I/O faults.
 *
 * The whole contract is one sentence: SAME SEED, SAME HISTORY. Everything
 * else here exists to keep that true.
 */

/** A seeded PRNG (mulberry32). Nothing in the system may reach Math.random. */
export const rng = (seed) => {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export class Sim {
  constructor(seed = 1) {
    this.seed = seed
    this.random = rng(seed)
    this.now = 0
    this.queue = [] // { at, seq, fn } — sorted; seq breaks ties DETERMINISTICALLY
    this.seq = 0
    this.history = []
    this.invariants = []
  }

  /** The virtual clock: never sleeps, jumps straight to the next event. */
  at(delay, fn, label = 'task') {
    this.queue.push({ at: this.now + delay, seq: this.seq++, fn, label })
    return this
  }

  invariant(text, fn) {
    this.invariants.push({ text, fn })
    return this
  }

  /** One step: pop the earliest event, run it, then check every invariant. */
  step() {
    if (!this.queue.length) return false
    this.queue.sort((a, b) => a.at - b.at || a.seq - b.seq)
    const task = this.queue.shift()
    this.now = task.at
    task.fn(this)
    this.history.push(`${this.now}: ${task.label}`)
    for (const inv of this.invariants)
      if (!inv.fn(this))
        throw new Error(`INVARIANT BROKEN at t=${this.now} (seed ${this.seed}): ${inv.text}\nhistory:\n  ${this.history.join('\n  ')}`)
    return true
  }

  run(limit = 10_000) {
    let n = 0
    while (this.step()) if (++n > limit) throw new Error('simulation did not converge')
    return this.history
  }

  /** Deterministic choice — the ONLY source of variation in a run. */
  pick(items) {
    return items[Math.floor(this.random() * items.length)]
  }
}

/**
 * A fault-injecting peripheral. Every real adapter needs a twin like this,
 * and the twin's faithfulness is the one thing a simulator cannot check
 * for you — keep it small enough to review by eye.
 */
export const flakyPeripheral = (sim, { failRate = 0, maxDelay = 0, files = {} } = {}) => ({
  load: (from) =>
    new Promise((resolve, reject) => {
      const delay = Math.floor(sim.random() * (maxDelay + 1))
      const fails = sim.random() < failRate
      sim.at(delay, () => (fails ? reject(new Error(`peripheral failed reading ${from}`)) : resolve({ data: files[from] ?? '' })), `load ${from}`)
    }),
  store: (to, data) =>
    new Promise((resolve, reject) => {
      const delay = Math.floor(sim.random() * (maxDelay + 1))
      const fails = sim.random() < failRate
      sim.at(delay, () => {
        if (fails) return reject(new Error(`peripheral failed writing ${to}`))
        // The partial write — the fault that finds the bugs nobody scripts.
        const written = sim.random() < 0.15 ? data.slice(0, Math.floor(data.length / 2)) : data
        files[to] = written
        resolve(written.length)
      }, `store ${to}`)
    }),
  files,
})
