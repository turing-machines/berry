/*
 * ═══════════════════════════════════════════════════════════════════════
 *  08 — TYPE NOTATION IN PLAIN JS: the whole JSDoc type language
 * ═══════════════════════════════════════════════════════════════════════
 *
 *  Types as a REVIEW tool, with no build step and no transpiler: the file
 *  stays plain `.js` and still typechecks. Verify this file with:
 *
 *    npx tsc --noEmit --allowJs --checkJs --strict --target es2024 \
 *            --module nodenext --moduleResolution nodenext \
 *            paradigms/notation/reference/08-types-jsdoc.js
 *
 *  1  primitives, literals, unions, intersections, nullability
 *  2  objects: inline, @typedef, optional, readonly, index signatures
 *  3  arrays and tuples
 *  4  functions: @param, @returns, @callback, rest, optional, defaults
 *  5  generics: @template, constraints, defaults, multiple parameters
 *  6  classes: fields, visibility, implements, this-types
 *  7  narrowing: type guards, assertion functions, discriminated unions
 *  8  casts, satisfies-by-hand, const-ness, and `@ts-expect-error`
 *  9  importing types across files, and @import
 * 10  branded / nominal types — how to make two strings incompatible
 * 11  utility types worth memorizing
 * 12  overloads, and the JSDoc spelling of them
 * 13  when to stop and use TypeScript instead
 *
 *  Run: node paradigms/notation/reference/08-types-jsdoc.js
 */

/** @type {string[]} */
const out = []
const show = (/** @type {string} */ s, /** @type {unknown[]} */ ...v) =>
  out.push(`${s} ${v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`)

// ── 1. primitives, literals, unions, intersections ─────────────────────────

/** @type {string} */
let name = 'berry'

/** @type {'user' | 'assistant' | 'data' | 'call'} — a literal union: the cheapest enum */
let blockType = 'user'

/** @type {number | null} — nullability is explicit, always */
let size = null

/** @type {{ a: number } & { b: string }} — intersection: both at once */
const both = { a: 1, b: 'two' }

/** @type {unknown} — the honest "I do not know"; `any` is the dishonest one */
let foreign = JSON.parse('{}')

show('1.', `${name} ${blockType} ${size} ${JSON.stringify(both)} ${typeof foreign}`)

// ── 2. objects ─────────────────────────────────────────────────────────────

/**
 * @typedef {object} Cell
 * @property {string} key                    a path: "tools/<name>", "system/<key>"
 * @property {unknown} [value]               optional — the [] is the whole syntax
 * @property {string} [at]                   an address: a name late-binds, a hash pins
 * @property {readonly string[]} [tags]      readonly arrays, too
 */

/** @typedef {{ [key: string]: number }} Counters — an index signature */
/** @typedef {Record<string, Cell>} CellMap — usually clearer than the above */

/** @type {Cell} */
const cell = { key: 'tools/bash', value: { params: {} }, tags: ['systool'] }

/** @type {Counters} */
const counters = { blocks: 12, calls: 3 }

show('2.', cell.key, `counters=${JSON.stringify(counters)}`)

// ── 3. arrays and tuples ───────────────────────────────────────────────────

/** @type {string[]} */
const names = ['a', 'b']
/** @type {Array<Cell>} — the two spellings are identical */
const cells = [cell]
/** @type {[string, number]} — a TUPLE: fixed length, positional types */
const pair = ['blocks', 12]
/** @type {[name: string, count: number]} — labelled tuple elements */
const labelled = ['calls', 3]
/** @type {readonly [string, ...number[]]} — rest elements in a tuple */
const head = ['sizes', 1, 2, 3]

show('3.', `${names} | ${cells.length} | ${pair[0]}=${pair[1]} | ${labelled[0]} | ${head.length}`)

// ── 4. functions ───────────────────────────────────────────────────────────

/**
 * @param {Cell[]} list          the cells to fold, oldest first
 * @param {string} [prefix]      optional filter
 * @param {...string} rest       rest parameters
 * @returns {Record<string, unknown>}
 */
function fold(list, prefix = '', ...rest) {
  void rest
  /** @type {Record<string, unknown>} */
  const image = {}
  for (const c of list) if (c.key.startsWith(prefix)) image[c.key] = c.value ?? null
  return image
}

/**
 * A function TYPE, named once and reused — the JSDoc equivalent of an
 * interface method. This is what a port's contract is written as.
 * @callback Loader
 * @param {string} from
 * @returns {Promise<{ data: string, media?: string }>}
 */

/** @type {Loader} */
const loader = async (from) => ({ data: `bytes of ${from}` })

/** Inline function type, when it is used once: @type {(a: number) => string} */
/** @type {(n: number) => string} */
const render = (n) => `#${n}`

show('4.', JSON.stringify(fold([cell], 'tools/')), (await loader('x')).data, render(7))

// ── 5. generics ────────────────────────────────────────────────────────────

/**
 * @template T
 * @param {T[]} items
 * @param {(item: T) => string} key
 * @returns {Record<string, T>}
 */
const byKey = (items, key) => Object.fromEntries(items.map((i) => [key(i), i]))

/**
 * Constrained + defaulted type parameters.
 * @template {{ key: string }} T          T must have a `key`
 * @template [U=string]                   U defaults to string
 * @param {T} item
 * @param {(v: T) => U} [fn]              optional: the [] marks it
 * @returns {U | string}
 */
const projectCell = (item, fn) => (fn ? fn(item) : item.key)

show('5.', JSON.stringify(byKey([cell], (c) => c.key)), projectCell(cell), String(projectCell(cell, (c) => c.key.length)))

// ── 6. classes ─────────────────────────────────────────────────────────────

/**
 * A PORT is an object with methods, so it is a `@typedef {object}` whose
 * properties are function types. `@callback` alone defines a FUNCTION —
 * a class cannot implement one, and `@implements {Loader}` is the mistake
 * that teaches this (TS2420: "provides no match for the signature").
 *
 * @typedef {object} LoaderPort
 * @property {Loader} load
 */

/**
 * @implements {LoaderPort}
 */
class MemoryLoader {
  /** @type {Map<string, string>} — a typed private field */
  #files = new Map()

  /** @param {Record<string, string>} files */
  constructor(files) {
    for (const [k, v] of Object.entries(files)) this.#files.set(k, v)
  }

  /**
   * @param {string} from
   * @returns {Promise<{ data: string, media?: string }>}
   */
  async load(from) {
    const data = this.#files.get(from)
    if (data === undefined) throw new Error(`no such address: ${from}`)
    return { data, media: 'text/plain' }
  }

  /**
   * A THIS-TYPE: the return type follows the subclass, so chaining works
   * on derived classes without a cast.
   * @returns {this}
   */
  self() {
    return this
  }
}

show('6.', (await new MemoryLoader({ 'a.txt': 'hello' }).self().load('a.txt')).data)

// ── 7. narrowing ───────────────────────────────────────────────────────────

/**
 * A TYPE GUARD: the `x is T` return type teaches the checker.
 * @param {unknown} v
 * @returns {v is Cell}
 */
const isCell = (v) => typeof v === 'object' && v !== null && typeof (/** @type {{key?: unknown}} */ (v).key) === 'string'

/**
 * An ASSERTION function: it narrows for everything AFTER the call.
 * @param {unknown} v
 * @returns {asserts v is Cell}
 */
function assertCell(v) {
  if (!isCell(v)) throw new TypeError('not a cell')
}

/** A DISCRIMINATED UNION plus exhaustive matching via `never`. */
/**
 * @typedef {{ tag: 'write', to: string } | { tag: 'say', words: string }} Effect
 */

/** @param {Effect} e @returns {string} */
const describe = (e) => {
  switch (e.tag) {
    case 'write':
      return `write to ${e.to}` // e is narrowed here
    case 'say':
      return `say "${e.words}"`
    default: {
      /** @type {never} — if a case is added and not handled, THIS line fails to compile */
      const exhaustive = e
      throw new Error(`unhandled effect: ${JSON.stringify(exhaustive)}`)
    }
  }
}

assertCell(cell)
show('7.', `guard=${isCell(cell)}`, describe({ tag: 'say', words: 'hi' }), describe({ tag: 'write', to: 'out.txt' }))

// ── 8. casts, const-ness, expected errors ──────────────────────────────────

// A cast is a type annotation immediately before a PARENTHESIZED value.
// The parentheses are mandatory — without them the annotation attaches to
// the statement, not the expression.
const casted = /** @type {Cell} */ ({ key: 'tools/x' })

// There is no "as const" in JSDoc. The idiom is a frozen object plus a
// keyof-derived union, which gets you the same literal narrowing.
const KINDS = Object.freeze({ user: 'user', assistant: 'assistant' })
/** @typedef {keyof typeof KINDS} Kind */
/** @type {Kind} */
const kind = 'user'

// @ts-expect-error — the line below is WRONG on purpose; the checker must
// report it, and if it ever stops being an error, this comment fails instead.
const wrong = /** @type {number} */ ('not a number')

show('8.', casted.key, kind, typeof wrong)

// ── 9. importing types across files ────────────────────────────────────────

// Two spellings.
//   inline, anywhere a type is expected:
//     /** \@type {import('./ports.js').Loader} */
//   hoisted once at the top of the file (TS 5.5+), which reads better:
//     /** \@import { Loader } from './ports.js' */
// Below, the inline form against a real builtin:
/** @type {import('node:events').EventEmitter | null} */
let bus = null
show('9.', `imported type used: ${bus === null}`)

// ── 10. branded (nominal) types ────────────────────────────────────────────

/**
 * JS structural typing says every string is every other string. When two
 * of them must NOT be interchangeable — a hash and a name, cents and
 * dollars, a raw and an escaped string — brand them. The brand exists only
 * at type level; at runtime it is the same string.
 *
 * @typedef {string & { readonly __brand: 'Hash' }} Hash
 * @typedef {string & { readonly __brand: 'LineName' }} LineName
 */

/** @param {string} s @returns {Hash} */
const asHash = (s) => /** @type {Hash} */ (s)
/** @param {string} s @returns {LineName} */
const asLine = (s) => /** @type {LineName} */ (s)

/** @param {Hash} at @returns {string} */
const readAt = (at) => `reading ${at}`

show('10.', readAt(asHash('#abc')), '— passing asLine("bridge") here would be a compile error, though both are strings')
void asLine

// ── 11. utility types worth memorizing ─────────────────────────────────────

/** @typedef {Partial<Cell>} PartialCell        every field optional */
/** @typedef {Required<Cell>} RequiredCell      every field mandatory */
/** @typedef {Readonly<Cell>} FrozenCell        every field readonly */
/** @typedef {Pick<Cell, 'key' | 'at'>} CellRef only those fields */
/** @typedef {Omit<Cell, 'tags'>} Untagged      all but those */
/** @typedef {Record<string, Cell>} Cells       a map */
/** @typedef {ReturnType<typeof fold>} Image    infer from a function */
/** @typedef {Parameters<typeof fold>} FoldArgs its parameter tuple as a tuple */
/** @typedef {Awaited<ReturnType<Loader>>} Loaded unwrap a promise */
/** @typedef {NonNullable<string | null>} Sure  drop null/undefined */

/** @type {CellRef} */
const ref = { key: 'tools/bash', at: 'text/bash' }
show('11.', JSON.stringify(ref))

// ── 12. overloads ──────────────────────────────────────────────────────────

// Overloads: one comment block per signature, then the implementation's
// own block last. Worth it only when the return type genuinely DEPENDS on
// the argument type; otherwise a union return is simpler and honest.

/**
 * @overload
 * @param {string} at
 * @returns {Cell}
 */
/**
 * @overload
 * @param {string[]} at
 * @returns {Cell[]}
 */
/**
 * @param {string | string[]} at
 * @returns {Cell | Cell[]}
 */
function resolve(at) {
  return Array.isArray(at) ? at.map((k) => ({ key: k })) : { key: at }
}

show('12.', JSON.stringify(resolve('tools/a')), JSON.stringify(resolve(['tools/a', 'tools/b'])))

// ── 13. when to stop ───────────────────────────────────────────────────────

/**
 * Use JSDoc when: the runtime must stay plain .js; the types are shape
 * discipline for reviewers; the project is small; or you want types without
 * owning a build.
 *
 * Switch to TypeScript when any of these appear:
 *   - conditional / mapped types (`T extends U ? A : B`), which JSDoc can
 *     only express by importing from a .d.ts anyway;
 *   - heavy generic inference where the annotation noise exceeds the code;
 *   - a public API whose types are the product;
 *   - a team that will not maintain comments (types in comments rot exactly
 *     as fast as any other comment — the checker is the only cure, so put
 *     `tsc --checkJs` in CI or do not pretend the file is typed).
 *
 * The escape hatch that makes JSDoc scale: put the hard types in a `.d.ts`
 * beside the module and `@import` them. You get the full type language and
 * keep the runtime file plain.
 */
show('13.', 'the decision rule is written above — the checker in CI is what makes any of it real')

console.log(out.join('\n'))
export { asHash, byKey, describe, fold, isCell, MemoryLoader, resolve }
