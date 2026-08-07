/**
 * TYPING PLAIN JAVASCRIPT — JSDoc, checkable by `tsc --checkJs` with no
 * build step and no transpiler. Useful when you want types as a REVIEW
 * tool rather than as a compilation target, or when the runtime must stay
 * plain `.js` (as everything in this tree does).
 *
 * The rule that decides between JSDoc and TypeScript: does a wrong type
 * cause DAMAGE THAT LASTS? If yes — an eternal record, a protocol on the
 * wire, a stored schema — use the real type system and enforce it in CI.
 * If it is internal shape discipline, JSDoc costs nothing and drifts less
 * than a comment.
 */

/**
 * @typedef {object} Cell
 * @property {string} key A path: "tools/<name>", "system/<key>", "view/<key>".
 * @property {unknown} [value] What a caller sees. A said absence clears the key.
 * @property {string} [at] The ADDRESS of what runs — a name late-binds, a hash pins.
 */

/**
 * @typedef {object} Entry
 * @property {unknown} value
 * @property {string} [at]
 * @property {string} [from] The declaring cell — the birth certificate.
 */

/** @typedef {{ system: Map<string, string>, tools: Record<string, Entry> }} Image */

/**
 * A union that documents the LAW, not just the shape. The comment on each
 * member is the thing a type alone cannot carry, and it is why a typedef
 * beside the law beats a type in a separate file.
 *
 * @typedef {'open'|'spoke'|'covered'|'settled'|'none'} Ratification
 *   open    — an uncovered ask stands; it outranks everything
 *   spoke   — only THIS turn's words cover the mail
 *   covered — the turn OPENED over mail an earlier reply answers
 *   settled — reports of finished work: they ask nothing
 *   none    — no mail at all
 */

/**
 * Generic helper, in JSDoc. Yes, generics work.
 * @template T
 * @param {T[]} items
 * @param {(item: T) => string} key
 * @returns {Record<string, T>}
 */
export const byKey = (items, key) => Object.fromEntries(items.map((i) => [key(i), i]))

/**
 * @param {Cell[]} cells
 * @returns {Image}
 */
export const fold = (cells) => {
  /** @type {Image} */
  const img = { system: new Map(), tools: {} }
  for (const c of cells) {
    if (c.key.startsWith('system/')) img.system.set(c.key, String(c.value ?? ''))
    else if (c.key.startsWith('tools/')) img.tools[c.key.slice(6)] = { value: c.value ?? null, at: c.at }
  }
  return img
}

/**
 * Casting and narrowing without TypeScript syntax:
 * @param {unknown} v
 * @returns {v is Cell}
 */
export const isCell = (v) =>
  typeof v === 'object' && v !== null && typeof (/** @type {{key?: unknown}} */ (v).key) === 'string'

/**
 * Importing types across files — the JSDoc spelling of `import type`:
 * `@import` at the top, or inline:
 * @param {import('./errors.js').ok extends Function ? unknown : never} _unused
 */
export const _typeImportExample = (_unused) => undefined
