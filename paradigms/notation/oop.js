/**
 * NOTATION 1 — classical OOP.
 *
 * Right when there is a genuine aggregate with an invariant to protect
 * across many operations. Here the invariant is: "cells are append-only,
 * and the image is never mutated by anyone but me". Private fields make
 * breaking it unrepresentable rather than merely discouraged.
 *
 * Wrong when the thing is a projection — then the class is an identity
 * nobody asked for, and every test has to construct it.
 */
export class Image {
  #cells = []

  /** Readonly to every holder; the owner mutates through its own field. */
  get cells() {
    return this.#cells
  }

  lay(key, value = null, at = null) {
    if (typeof key !== 'string' || !key) throw new Error('a cell needs a key — a path like "tools/<name>"')
    this.#cells.push(Object.freeze({ key, value, at }))
    return this
  }

  clear(key) {
    return this.lay(key, null, null)
  }

  /** The fold. A later cell shadows an earlier one; a said absence clears. */
  fold() {
    const out = { system: new Map(), tools: {} }
    for (const cell of this.#cells) this.#apply(out, cell)
    return out
  }

  #apply(out, cell) {
    const { key, value, at } = cell
    const dead = !this.#held(value) && !at
    if (key.startsWith('system/')) {
      dead ? out.system.delete(key) : out.system.set(key, String(value))
      return
    }
    if (!key.startsWith('tools/')) return // inert: remembered, not interpreted
    const name = key.slice('tools/'.length)
    if (dead) {
      delete out.tools[name]
      return
    }
    const entry = { value: this.#held(value) ? value : null, ...(at ? { at } : {}) }
    // THE GRANT: a bare address landing on another live tools cell inherits
    // it whole — value and entry point alike. A grant is a reference, never
    // a copy, so re-aiming the source upgrades the grantee too.
    if (!this.#held(value) && at?.startsWith('tools/')) {
      const source = out.tools[at.slice('tools/'.length)]
      if (source) return void (out.tools[name] = { ...source, from: key })
    }
    // AN AMENDMENT KEEPS WHAT IT DOES NOT NAME: a re-aim with no value
    // keeps the standing interface instead of amputating it.
    const prior = out.tools[name]
    if (!this.#held(entry.value) && prior && this.#held(prior.value)) entry.value = prior.value
    out.tools[name] = entry
  }

  #held(v) {
    return v !== null && v !== undefined && v !== ''
  }
}

export const build = (cells) => {
  const img = new Image()
  for (const c of cells) img.lay(c.key, c.value ?? null, c.at ?? null)
  return img.fold()
}
