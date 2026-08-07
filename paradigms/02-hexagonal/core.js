/**
 * The application core. It imports NOTHING from the platform — no node:
 * builtins, no SDKs, no globals with a clock or a random source in them.
 * Everything it needs arrives as `deps`, and everything it does is a
 * decision plus a port call.
 *
 * The test of this file: it runs unchanged in the browser, in a worker, in
 * a Rust port with the same shape. If that is not true, something leaked.
 */

/** @import { Deps } from './ports.js' */

export class Session {
  /** @param {Deps} deps */
  constructor(deps) {
    this.deps = deps
    this.record = []
  }

  #append(type, payload, by) {
    const entry = Object.freeze({ type, payload, by, at: this.deps.clock.now() })
    this.record.push(entry)
    return entry
  }

  /**
   * Bring bytes in from a peripheral address. The core knows two things
   * only: that an address is opaque, and that bytes live in a blob store.
   * What the address NAMES — a file, a device, a socket — is the adapter's
   * own affair, and the core is better for not knowing.
   */
  async bringIn(from) {
    const loaded = await this.deps.peripheral.load(from)
    const { blob, size } = this.deps.blobs.save(loaded.data)
    return this.#append('data', { blob, size, from, media: loaded.media }, 'core')
  }

  /** Ask the model one step, record what it said. */
  async step(system, words) {
    this.#append('user', words, 'user')
    const out = await this.deps.model.step({
      system,
      messages: this.record.filter((e) => e.type === 'user' || e.type === 'assistant'),
    })
    this.#append('assistant', out.text, 'model')
    return out
  }

  /** Write a recorded block back out. */
  async writeOut(index, to) {
    const entry = this.record[index]
    if (!entry) throw new Error(`nothing recorded at ${index}`)
    const bytes = entry.type === 'data' ? this.deps.blobs.load(entry.payload.blob) : String(entry.payload)
    if (bytes === undefined) throw new Error('blob missing from the store')
    return this.deps.peripheral.store(to, bytes)
  }
}
