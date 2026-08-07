/**
 * Object capabilities. Authority IS the reference: no gate, no ACL, no
 * "current user". A module that wants power must be HANDED it, and the
 * only way to hand out less is to hand out a different, narrower object.
 *
 * Read the exports as a vocabulary: make, attenuate, revoke, seal.
 */

/** The raw power — the thing nobody above should ever hold directly. */
export const makeFileSystem = (files = {}) => ({
  read: (path) => {
    if (!(path in files)) throw new Error(`no such file: ${path}`)
    return files[path]
  },
  write: (path, bytes) => {
    files[path] = bytes
    return bytes.length
  },
  list: () => Object.keys(files),
})

/** ATTENUATION 1 — fewer verbs. */
export const readOnly = (fs) => Object.freeze({ read: fs.read, list: fs.list })

/** ATTENUATION 2 — fewer nouns: one subtree, and no way to climb out. */
export const chroot = (fs, prefix) => {
  const under = (p) => {
    const full = `${prefix}/${p}`
    // The check is on the RESOLVED path — the classic escape is "../".
    if (!full.startsWith(`${prefix}/`) || full.includes('..')) throw new Error(`outside the grant: ${p}`)
    return full
  }
  return Object.freeze({
    read: (p) => fs.read(under(p)),
    write: (p, b) => fs.write(under(p), b),
    list: () => fs.list().filter((f) => f.startsWith(`${prefix}/`)).map((f) => f.slice(prefix.length + 1)),
  })
}

/** ATTENUATION 3 — fewer uses: authority with a budget. */
export const metered = (cap, budget) => {
  let left = budget
  return Object.freeze({
    ...Object.fromEntries(
      Object.entries(cap).map(([verb, fn]) => [
        verb,
        (...args) => {
          if (left-- <= 0) throw new Error(`grant exhausted after ${budget} uses`)
          return fn(...args)
        },
      ]),
    ),
    get remaining() {
      return left
    },
  })
}

/**
 * REVOCATION. You cannot un-give a reference — so never give the raw one:
 * give a forwarder you still hold the switch for. This is the pattern that
 * makes "temporary access" expressible at all.
 */
export const revocable = (cap) => {
  let live = cap
  const forwarder = Object.freeze(
    Object.fromEntries(
      Object.keys(cap).map((verb) => [
        verb,
        (...args) => {
          if (!live) throw new Error('this grant was revoked')
          return live[verb](...args)
        },
      ]),
    ),
  )
  return [forwarder, () => (live = null)]
}

/**
 * SEALER / UNSEALER: pass a value THROUGH code that must not read it. The
 * box is opaque to everyone except the holder of the matching unsealer —
 * the object-capability spelling of "the tape keeps only the mark".
 */
export const makeSealerPair = () => {
  const contents = new WeakMap()
  const brand = {}
  return {
    seal: (value) => {
      const box = Object.freeze({ brand: 'sealed' })
      contents.set(box, { brand, value })
      return box
    },
    unseal: (box) => {
      const held = contents.get(box)
      if (!held || held.brand !== brand) throw new Error('not my box')
      return held.value
    },
  }
}

/**
 * The grant table: hand a callee names from YOUR OWN holdings. The lookup
 * failing IS the security property — amplification is impossible by
 * construction, never by a check somebody could forget.
 */
export const grant = (mine, names) => {
  const out = {}
  for (const n of names) {
    if (!(n in mine)) throw new Error(`nothing to hand: you do not hold "${n}" — yours: ${Object.keys(mine).join(', ') || '(none)'}`)
    out[n] = mine[n]
  }
  return Object.freeze(out)
}
