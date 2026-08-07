/**
 * Projections: pure functions of the log. Every one of them must be able
 * to answer from the log ALONE — that is the property that keeps a view
 * from quietly becoming a second source of truth.
 *
 * Note the shape: `fold` takes a walk (an iterable of entries), never the
 * Log object. A projection that cannot be tested against a plain array of
 * entries has reached into the record's machinery and is no longer pure.
 */

/** The image: cells laid along a trajectory, later shadowing earlier. */
export const image = (walk) => {
  const cells = []
  for (const e of walk) if (e.type === 'set') cells.push(e)
  const out = { system: new Map(), tools: {} }
  // The walk yields newest first; apply oldest first so later shadows earlier.
  for (let i = cells.length - 1; i >= 0; i--) {
    const { key, value } = cells[i].payload
    const dead = value === null || value === ''
    if (key.startsWith('system/')) dead ? out.system.delete(key) : out.system.set(key, value)
    else if (key.startsWith('tools/')) {
      const name = key.slice('tools/'.length)
      if (dead) delete out.tools[name]
      else out.tools[name] = value
    }
    // Every other key is inert: the log remembers it, the image ignores it.
  }
  return out
}

/** The name table: the newest binding of each durable name. */
export const names = (entries) => {
  const out = new Map()
  for (const e of entries) if (e.type === 'ref') out.set(e.payload.name, e.payload.at)
  return out
}

/**
 * The unseen stretch: everything on this line since a marker, newest
 * first. This is the mail question — "what landed that I have not
 * answered" — and it is the third and last walk this miniature needs.
 */
export const unseen = (log, tip, covered) => {
  const floor = covered ? (log.indexOf(covered) ?? -1) : -1
  const out = []
  for (const e of log.trajectory(tip)) {
    if (e.seq <= floor) break
    out.push(e)
  }
  return out
}

/**
 * The rebuild proof: a view maintained incrementally must equal the view
 * folded from scratch. Keep this function; it is the only thing standing
 * between a projection and a second truth.
 */
export const rebuild = (log, tip) => image(log.trajectory(tip))
