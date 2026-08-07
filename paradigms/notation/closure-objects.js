/**
 * NOTATION 4 — closure objects: a factory returning a frozen API.
 *
 * JavaScript's own idiom, and the one the capability model (see 06) is
 * built on: the closure IS the boundary. There is no `#private` to reflect
 * around, no prototype to patch, no `this` to lose — and what the caller
 * holds is exactly what it may do.
 *
 * Right when you need real privacy, no inheritance, and an object that can
 * safely be handed to code you do not trust.
 */

const held = (v) => v !== null && v !== undefined && v !== ''

export const makeImage = () => {
  // Truly private: not reachable from the returned object, at all.
  const cells = []

  const apply = (out, { key, value, at }) => {
    const dead = !held(value) && !at
    if (key.startsWith('system/')) return void (dead ? out.system.delete(key) : out.system.set(key, String(value)))
    if (!key.startsWith('tools/')) return
    const name = key.slice('tools/'.length)
    if (dead) return void delete out.tools[name]
    const source = at?.startsWith('tools/') ? out.tools[at.slice('tools/'.length)] : undefined
    if (!held(value) && source) return void (out.tools[name] = { ...source, from: key })
    const prior = out.tools[name]
    out.tools[name] = {
      value: held(value) ? value : held(prior?.value) ? prior.value : null,
      ...(at ? { at } : {}),
    }
  }

  return Object.freeze({
    lay(key, value = null, at = null) {
      if (typeof key !== 'string' || !key) throw new Error('a cell needs a key')
      cells.push(Object.freeze({ key, value, at }))
      return this
    },
    fold() {
      const out = { system: new Map(), tools: {} }
      for (const c of cells) apply(out, c)
      return out
    },
    /** ATTENUATION for free: hand out a narrower object, not a flag. */
    readOnly() {
      const self = this
      return Object.freeze({ fold: () => self.fold() })
    },
    get size() {
      return cells.length
    },
  })
}

export const build = (list) => {
  const img = makeImage()
  for (const c of list) img.lay(c.key, c.value ?? null, c.at ?? null)
  return img.fold()
}
