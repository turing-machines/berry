/**
 * The kernel: the only mutable state in the system, plus the primitives
 * that touch it. No policy lives here — no idea what a "tool" is, what a
 * "greeting" is, or in what order things should happen. Policy is
 * userland, and userland is data.
 *
 * The state is readonly to every holder; the kernel mutates through
 * private fields. In a typed core this is enforced by the compiler, which
 * is the only enforcement worth having: a rule the type system can express
 * must never live as a convention.
 */
export class Kernel {
  #record = []
  #names = new Map()
  #cells = new Map()

  get record() {
    return this.#record
  }
  get names() {
    return new Map(this.#names)
  }
  get cells() {
    return new Map(this.#cells)
  }

  /** The four state touches. Everything above the waist is made of these. */
  _append(type, payload, by) {
    const entry = Object.freeze({ type, payload, by, seq: this.#record.length })
    this.#record.push(entry)
    return entry
  }
  _bind(name, at) {
    this.#names.set(name, at)
  }
  _lay(key, value) {
    value === null ? this.#cells.delete(key) : this.#cells.set(key, value)
  }
  _resolve(addr) {
    if (this.#names.has(addr)) return this.#record[this.#names.get(addr)]
    if (this.#cells.has(addr)) return { type: 'cell', payload: this.#cells.get(addr) }
    return this.#record[Number(addr)] ?? undefined
  }
}
