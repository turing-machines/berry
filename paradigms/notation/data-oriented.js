/**
 * NOTATION 3 — data-oriented: the behaviour is a TABLE.
 *
 * Right when the set of CASES is what changes. A new key kind is a new
 * row, not a new branch — and the whole semantics is readable on one
 * screen by someone who has never opened this file before.
 *
 * This is what berry's systool declarations already are: a record of
 * name -> { description, params }, with the dispatcher reading the same
 * set the model reads. One list by construction, never two statements
 * that a witness has to keep in step.
 */

const held = (v) => v !== null && v !== undefined && v !== ''
const dead = (c) => !held(c.value) && !c.at

/**
 * THE TABLE. Each row: which keys it claims, what it does, and — the part
 * that makes a table better than a switch — a one-line statement of the
 * law, which can be printed, documented, and asserted against.
 */
export const REGIONS = [
  {
    prefix: 'system/',
    law: 'standing text: it joins this line\'s own prompt from the very next step',
    apply(img, cell) {
      dead(cell) ? img.system.delete(cell.key) : img.system.set(cell.key, String(cell.value))
    },
  },
  {
    prefix: 'tools/',
    law: 'the table: value is the interface a caller sees, "at" is what runs',
    apply(img, cell) {
      const name = cell.key.slice('tools/'.length)
      if (dead(cell)) return void delete img.tools[name]
      const source = cell.at?.startsWith('tools/') ? img.tools[cell.at.slice('tools/'.length)] : undefined
      if (!held(cell.value) && source) return void (img.tools[name] = { ...source, from: cell.key })
      const prior = img.tools[name]
      img.tools[name] = {
        value: held(cell.value) ? cell.value : (held(prior?.value) ? prior.value : null),
        ...(cell.at ? { at: cell.at } : {}),
      }
    },
  },
  {
    prefix: 'view/',
    law: 'the window\'s own ground — older blocks leave the window, never the record',
    apply(img, cell) {
      img.view ??= new Map()
      dead(cell) ? img.view.delete(cell.key) : img.view.set(cell.key, cell.at ?? cell.value)
    },
  },
  {
    // The catch-all row is DELIBERATE and documented: inertness is a law
    // ("the tape remembers it, the image ignores it"), not a gap.
    prefix: '',
    law: 'inert: the record remembers the cell, the image never interprets it',
    apply() {},
  },
]

export const regionOf = (key) => REGIONS.find((r) => key.startsWith(r.prefix))

export const build = (cells) => {
  const img = { system: new Map(), tools: {}, view: new Map() }
  for (const c of cells) regionOf(c.key).apply(img, { key: c.key, value: c.value ?? null, at: c.at ?? null })
  return img
}

/** The table prints itself — documentation that cannot drift from behaviour. */
export const manual = () => REGIONS.map((r) => `${r.prefix || '(anything else)'} — ${r.law}`).join('\n')
