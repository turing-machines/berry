/**
 * ═══════════════════════════════════════════════════════════════════════
 *  07 — MODULE NOTATION (ESM): every construct, in one file
 * ═══════════════════════════════════════════════════════════════════════
 *
 *  1  named / default / namespace imports, and renaming
 *  2  live bindings — the thing ESM has and CommonJS does not
 *  3  re-exports, barrels, and why barrels are usually a mistake
 *  4  side-effect imports and the module-as-singleton
 *  5  dynamic import() and top-level await
 *  6  import attributes: `with { type: 'json' }`
 *  7  subpath imports (#internal) and export maps
 *  8  import.meta: url, dirname, filename, resolve, main-module detection
 *  9  circular imports: exactly what works and what throws
 * 10  the node: prefix, and specifier kinds
 * 11  ESM vs CJS interop: createRequire, and the one-way door
 * 12  the traps
 *
 *  Run: node paradigms/notation/reference/07-modules.js
 */

// ── 1. the import forms ────────────────────────────────────────────────────

import theDefault, { greet, NAME, renamed } from './_mod/exports.js'
//     ^default    ^named          ^renamed at the source
import { NAME as MODULE_NAME } from './_mod/exports.js' // renamed at the import
import * as everything from './_mod/exports.js' // the namespace object

// ── 2. live bindings ───────────────────────────────────────────────────────
import { bump, counter } from './_mod/exports.js'

// ── 4. side-effect only (no bindings): runs the module, once, ever ────────
import './_mod/internal.js'

// ── 6. import attributes ───────────────────────────────────────────────────
import config from './_mod/config.json' with { type: 'json' }

// ── 9. circular imports ────────────────────────────────────────────────────
import { both, whatBSawAtTopLevel } from './_mod/cycle-a.js'

// ── 10. the node: prefix — unambiguous, unshadowable by a package ─────────
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const out = []
const show = (s, ...v) => out.push(`${s} ${v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`)

show('1.', `named=${NAME}`, `renamed-at-source=${renamed()}`, `renamed-at-import=${MODULE_NAME}`, `default=${theDefault.kind}`)
show('1.', `namespace keys: ${Object.keys(everything).sort().join(', ')}`)
/**
 * The namespace object is a strange exotic object, and the details bite:
 * SEALED and non-extensible, null prototype, `Symbol.toStringTag ===
 * 'Module'` — yet `Object.isFrozen` reports FALSE, because each descriptor
 * still says `writable: true`. Its [[Set]] always fails regardless: silently
 * in sloppy code, and with a TypeError inside any module (all strict).
 */
let assignResult = 'no throw'
try {
  everything.NAME = 'tampered'
} catch (e) {
  assignResult = e.constructor.name
}
show('1.', `namespace: sealed=${Object.isSealed(everything)} extensible=${Object.isExtensible(everything)} proto=${Object.getPrototypeOf(everything)} tag=${everything[Symbol.toStringTag]}`)
show('1.', `isFrozen lies here (writable:true in the descriptor): ${Object.isFrozen(everything)} — but assignment gives ${assignResult}`)

// ── 2. live bindings, demonstrated ─────────────────────────────────────────

/**
 * `counter` is not a copy of a number — it is a BINDING to the exporter's
 * variable. This is why `import { x }` cannot be reassigned locally, and
 * why ESM cycles can work at all.
 */
show('2.', `before: ${counter}`)
bump()
bump()
show('2.', `after two bumps, the imported binding shows: ${counter} ← a live view, not a snapshot`)
show('2.', 'and an imported binding is read-only: assigning to it is a TypeError in strict mode (all modules are strict)')

// ── 3. re-exports and barrels ──────────────────────────────────────────────

/**
 * The forms (not executed here — this file has nothing to re-export):
 *
 *   export { a, b } from './x.js'        // re-export selected
 *   export * from './x.js'               // re-export all named (NOT default)
 *   export * as ns from './x.js'         // re-export as a namespace
 *   export { default as X } from './x.js'// promote a default to a name
 *
 * THE BARREL TRAP: an index.js that re-exports a whole directory couples
 * every consumer to every module in it. Importing one helper now loads
 * (and runs the side effects of) all thirty. It also creates cycles that
 * are invisible in the source, because the cycle goes through the barrel.
 * Use a barrel for a package's PUBLIC surface; never for internal wiring.
 */
show('3.', 'barrels: fine as a package boundary, a coupling machine inside one')

// ── 4. the module as a singleton ───────────────────────────────────────────

/**
 * A module body runs ONCE per resolved specifier per realm. That makes
 * module scope the simplest singleton in the language — and the most
 * common accidental global. If two consumers must not share it, export a
 * FACTORY, not an instance.
 */
export const sharedByEveryone = { note: 'module scope is a singleton — deliberate or accidental' }
export const makeOwn = () => ({ note: 'a factory hands each caller its own' })
show('4.', `singleton: ${sharedByEveryone.note}`, `| factory gives distinct objects: ${makeOwn() !== makeOwn()}`)

// ── 5. dynamic import + top-level await ────────────────────────────────────

/**
 * import() is a promise: conditional, lazy, and computable specifiers. It
 * is also the only way to load a module whose path is known at runtime.
 *
 * Top-level await (used throughout this file) makes a module ASYNC — every
 * importer waits for it. That is a real cost: one slow top-level await in a
 * leaf module delays the whole graph above it.
 */
const lazy = await import(`./_mod/${'exports'}.js`)
show('5.', `computed specifier: ${lazy.greet('world')}`, `| same module identity as the static import: ${lazy.NAME === NAME}`)

// ── 6. import attributes ───────────────────────────────────────────────────

show('6.', `json import: ${config.name}, budgets.block=${config.budgets.block}`)
show('6.', 'the attribute is REQUIRED for json and is part of the module cache key — the same URL with different attributes is a different module')

// ── 7. subpath imports and export maps ─────────────────────────────────────

/**
 * `#internal` resolved through _mod/package.json "imports". Two properties
 * worth the ceremony: the alias is PRIVATE to the package (no consumer can
 * reach it), and it can be CONDITIONAL — a different file for node, for
 * the browser, for development. See _mod/package.json.
 *
 * "exports" is the mirror: it defines the package's public surface and
 * makes everything else unreachable — deep-importing an internal file of a
 * package with an export map is an error, not a bad habit.
 */
show('7.', `#internal reached it: ${theDefault.via}`)
show('7.', 'the exports map makes "./exports.js" reachable as "." and hides everything unlisted')

// ── 8. import.meta ─────────────────────────────────────────────────────────

show('8.', `dirname=${import.meta.dirname.split('/').slice(-3).join('/')}`, `filename ends with ${import.meta.filename.split('/').at(-1)}`)
show('8.', `url scheme: ${new URL(import.meta.url).protocol}`)
show('8.', `resolve(): ${import.meta.resolve('./_mod/exports.js').split('/').slice(-2).join('/')}`)
/** "Am I the entry point?" — the ESM replacement for require.main === module. */
show('8.', `is this the main module: ${import.meta.filename === process.argv[1]}`)
/** The old dirname dance, for reading code written before import.meta.dirname: */
show('8.', `legacy dirname: ${dirname(fileURLToPath(import.meta.url)) === import.meta.dirname}`)

// ── 9. circular imports: what actually happens ─────────────────────────────

show('9.', `the cycle resolves and works: ${both()}`)
show('9.', `what B saw while A was still evaluating: ${JSON.stringify(whatBSawAtTopLevel)}`)
show('9.', 'FUNCTIONS are hoisted and callable across a cycle; a `const` read at top level is in its TDZ and THROWS')
show('9.', 'the cure is not "allow cycles" — it is to move the shared thing into a third module that neither imports')

// ── 10. specifier kinds ────────────────────────────────────────────────────

/**
 *   'node:fs'          builtin — always use the prefix: unambiguous, and no
 *                      package on npm can shadow it
 *   'ws'               bare — resolved through node_modules + export maps
 *   '#internal'        subpath import — private to the package (§7)
 *   './x.js'           relative — the EXTENSION IS MANDATORY in ESM
 *   'file:///abs/x.js' absolute URL — what import.meta.resolve returns
 *   'data:text/javascript,export const a=1'  data URL — real, and rarely wise
 */
const { a } = await import('data:text/javascript,export const a = "even data: URLs are modules"')
show('10.', a)

// ── 11. ESM ↔ CJS interop ──────────────────────────────────────────────────

/**
 * ESM can load CJS: `import cjs from 'pkg'` gives you module.exports as the
 * default, and Node's cjs-module-lexer usually also synthesizes named
 * exports. CJS loading ESM is the hard direction — historically only
 * `await import()`; Node 22+ can `require()` a synchronous ESM graph, but
 * one top-level await anywhere in it makes that fail.
 *
 * createRequire is the escape hatch that always works — for CJS-only
 * packages, and for reading package.json without an import attribute.
 */
const require = createRequire(import.meta.url)
const pkg = require('../../../package.json')
show('11.', `createRequire read package.json: name=${pkg.name}, type=${pkg.type}`)
show('11.', 'in ESM there is no __dirname, no __filename, no require, no module, no exports — by design')

// ── 12. the traps ──────────────────────────────────────────────────────────

/**
 * TRAP 1 — a missing file extension. ESM does not guess; './util' fails
 *   where './util.js' works. (TypeScript's rewriting of .ts→.js at emit is
 *   why the repo's tsconfig sets rewriteRelativeImportExtensions.)
 *
 * TRAP 2 — side effects at module top level. They run on IMPORT, in
 *   dependency order, before any of your code. A module that opens a
 *   socket at load time cannot be tested, mocked, or lazily avoided.
 *
 * TRAP 3 — top-level await in a widely-imported leaf. Every importer now
 *   waits for it. Prefer exporting an async factory.
 *
 * TRAP 4 — barrels creating invisible cycles (§3).
 *
 * TRAP 5 — mutating a namespace object. It is sealed, and its [[Set]]
 *   always fails — a TypeError inside a module, a silent no-op in sloppy
 *   CJS. Do not trust Object.isFrozen to tell you this (§1).
 *
 * TRAP 6 — two copies of "the same" module. A different specifier that
 *   resolves to a different URL (a symlink, a nested node_modules, a
 *   query string) is a DIFFERENT module with its own singleton state.
 *   This is the root cause of most "instanceof suddenly fails" reports.
 */
show('12.', 'traps documented above')

console.log(out.join('\n'))
