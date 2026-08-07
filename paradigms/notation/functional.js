/**
 * NOTATION 2 — functional.
 *
 * The data is plain and inert; every operation is a pure function of it.
 * Right for anything that is a PROJECTION: the answer is a function of the
 * input, so an object identity around it buys nothing and costs testability.
 *
 * Note what disappears: no construction in tests, no `this`, no lifecycle,
 * and the whole thing is trivially serializable and replayable.
 */

const held = (v) => v !== null && v !== undefined && v !== ''

const dead = (cell) => !held(cell.value) && !cell.at

/** system/ cells: text that stands. */
const applySystem = (img, cell) =>
  dead(cell)
    ? { ...img, system: without(img.system, cell.key) }
    : { ...img, system: { ...img.system, [cell.key]: String(cell.value) } }

/** tools/ cells: the table, with the grant and the amendment laws. */
const applyTool = (img, cell) => {
  const name = cell.key.slice('tools/'.length)
  if (dead(cell)) return { ...img, tools: without(img.tools, name) }

  const granted =
    !held(cell.value) && cell.at?.startsWith('tools/') ? img.tools[cell.at.slice('tools/'.length)] : undefined

  const entry = granted
    ? { ...granted, from: cell.key }
    : {
        value: held(cell.value) ? cell.value : (img.tools[name]?.value ?? null),
        ...(cell.at ? { at: cell.at } : {}),
      }

  return { ...img, tools: { ...img.tools, [name]: entry } }
}

const without = (obj, key) => Object.fromEntries(Object.entries(obj).filter(([k]) => k !== key))

/** The one dispatch, as a pure function. Unknown keys are inert. */
export const apply = (img, cell) =>
  cell.key.startsWith('system/') ? applySystem(img, cell) : cell.key.startsWith('tools/') ? applyTool(img, cell) : img

export const EMPTY = Object.freeze({ system: {}, tools: {} })

/** The fold IS the definition. Nothing is maintained; everything is derived. */
export const fold = (cells) => cells.reduce(apply, EMPTY)

/** Composition for free: any prefix of the history is a valid image. */
export const history = (cells) => cells.map((_, i) => fold(cells.slice(0, i + 1)))

export const build = (cells) => {
  const img = fold(cells.map((c) => ({ key: c.key, value: c.value ?? null, at: c.at ?? null })))
  return { system: new Map(Object.entries(img.system)), tools: img.tools }
}
