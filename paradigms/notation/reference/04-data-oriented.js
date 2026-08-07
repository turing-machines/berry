/**
 * ═══════════════════════════════════════════════════════════════════════
 *  04 — DATA-ORIENTED NOTATION: every construct, in one file
 * ═══════════════════════════════════════════════════════════════════════
 *
 *  Central claim: behaviour that lives in DATA can be printed, diffed,
 *  serialized, sent over a wire, validated, and extended without touching
 *  control flow. Behaviour that lives in code can only be read.
 *
 *  1  dispatch tables instead of switch/if-ladders
 *  2  tagged (discriminated) unions + exhaustive matching
 *  3  the rule table: rows with a law, printable as documentation
 *  4  state machines as data
 *  5  schema as data: validation, defaults, coercion from one declaration
 *  6  AoS vs SoA (array of structs vs struct of arrays)
 *  7  normalization: entities + indexes, and why you index late
 *  8  entity-component: composition by data, not by class
 *  9  the pipeline as data (see also 09-nanopass)
 * 10  configuration as data, and the "no silent default" law
 * 11  the traps: stringly-typed data, tables that need a comment, over-normalizing
 *
 *  Run: node paradigms/notation/reference/04-data-oriented.js
 */

const out = []
const show = (s, ...v) => out.push(`${s} ${v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`)

// ── 1. dispatch tables ─────────────────────────────────────────────────────

/**
 * The `switch` from 03 rewritten as data. Gains: you can enumerate the
 * cases, count them, assert on them, print them, and add one from a
 * config file. Loss: none, until a case needs control flow of its own.
 */
const RENDER = {
  user: (b) => `> ${b.payload}`,
  assistant: (b) => b.payload,
  data: (b) => `[${b.name}: ${b.size} bytes]`,
  call: (b) => `⟨${b.tool}⟩`,
}

/** A miss is STATED, and it names the whole known set — never a silent ''. */
const render = (b) => (RENDER[b.type] ?? ((x) => `[unknown type "${x.type}" — known: ${Object.keys(RENDER).join(', ')}]`))(b)

show('1.', [{ type: 'user', payload: 'hi' }, { type: 'data', name: 'a.txt', size: 12 }, { type: 'meteor' }].map(render).join(' '))
show('1.', `the surface is countable: ${Object.keys(RENDER).length} renderers`)

// ── 2. tagged unions + exhaustive matching ─────────────────────────────────

/**
 * A tagged union is the data-oriented answer to a class hierarchy: one
 * field carries the case, and every case carries only its own payload.
 * Constructors keep the tag spelling in ONE place.
 */
const Effect = {
  write: (to, bytes) => ({ tag: 'write', to, bytes }),
  say: (words) => ({ tag: 'say', words }),
  spawn: (at, name) => ({ tag: 'spawn', at, name }),
}

/** Exhaustiveness by construction: a missing arm throws at the call, and
 *  the check runs over the HANDLER, so adding a case breaks every match. */
const CASES = ['write', 'say', 'spawn']
const match = (value, handlers) => {
  const missing = CASES.filter((c) => !(c in handlers))
  if (missing.length) throw new Error(`non-exhaustive match — no arm for: ${missing.join(', ')}`)
  return handlers[value.tag](value)
}

show('2.', match(Effect.say('hello'), {
  write: (e) => `write ${e.bytes.length}b to ${e.to}`,
  say: (e) => `say "${e.words}"`,
  spawn: (e) => `spawn ${e.at}`,
}))
try {
  match(Effect.say('x'), { say: () => 'ok' })
} catch (e) {
  show('2.', e.message)
}

// ── 3. the rule table: rows that carry their own law ───────────────────────

/**
 * The upgrade over a plain dispatch table: each row states the LAW it
 * implements, so the table can print the manual. Documentation that is a
 * projection of behaviour cannot drift from it.
 */
const REGIONS = [
  { prefix: 'system/', law: 'standing text — joins this line\'s prompt from the next step', apply: (img, c) => img.system.set(c.key, c.value) },
  { prefix: 'tools/', law: 'the table — value is the interface, "at" is what runs', apply: (img, c) => (img.tools[c.key.slice(6)] = c.value) },
  { prefix: 'view/', law: 'the window ground — older blocks leave the window, never the record', apply: (img, c) => img.view.set(c.key, c.value) },
  { prefix: '', law: 'inert — the record remembers it, the image never interprets it', apply: () => {} },
]

const manual = () => REGIONS.map((r) => `  ${(r.prefix || '(anything else)').padEnd(16)} ${r.law}`).join('\n')
show('3.', `the table prints its own manual:\n${manual()}`)

// ── 4. state machines as data ──────────────────────────────────────────────

const MACHINE = {
  initial: 'waiting',
  states: {
    waiting: { on: { mail: 'stepping', kill: 'closed' } },
    stepping: { on: { drained: 'waiting', call: 'syncing', kill: 'closed' } },
    syncing: { on: { returned: 'stepping', budget: 'stepping', kill: 'closed' } },
    closed: { on: {} },
  },
}

const advance = (state, event) => {
  const next = MACHINE.states[state]?.on[event]
  if (!next) throw new Error(`"${event}" is not drawn in "${state}" — lawful: ${Object.keys(MACHINE.states[state]?.on ?? {}).join(', ') || '(nothing)'}`)
  return next
}

let st = MACHINE.initial
for (const e of ['mail', 'call', 'returned', 'drained']) st = advance(st, e)
show('4.', `ran to ${st}`)
try {
  advance('closed', 'mail')
} catch (e) {
  show('4.', e.message)
}
/** Because it is data, the machine can be ANALYZED, not just executed: */
const unreachable = Object.keys(MACHINE.states).filter(
  (s) => s !== MACHINE.initial && !Object.values(MACHINE.states).some((d) => Object.values(d.on).includes(s)),
)
show('4.', `static analysis for free — unreachable states: ${unreachable.length ? unreachable : '(none)'}`)

// ── 5. schema as data ──────────────────────────────────────────────────────

/**
 * One declaration drives validation, defaults, coercion, and the docs. The
 * alternative — a validate() function plus a defaults object plus a doc
 * comment — is the same knowledge stated three times.
 */
const SPAWN_SCHEMA = {
  at: { type: 'string', required: true, doc: 'the address of a block: a name, a cell key, or a hash' },
  name: { type: 'string', doc: 'a durable name for the line; defaults to <address>@<site>' },
  tools: { type: 'array', default: [], coerce: (v) => (typeof v === 'string' ? v.split(/[,\s]+/).filter(Boolean) : v), doc: 'names granted from your own table' },
  deliver: { type: 'string', default: 'here', oneOf: ['here', 'none'], doc: 'where each reply lands' },
}

const read = (schema, input) => {
  const value = {}
  const faults = []
  for (const [key, spec] of Object.entries(schema)) {
    let v = input[key]
    if (v !== undefined && spec.coerce) v = spec.coerce(v)
    if (v === undefined) v = spec.default
    if (v === undefined && spec.required) faults.push(`"${key}" is required — ${spec.doc}`)
    else if (v !== undefined && spec.oneOf && !spec.oneOf.includes(v) && !(key === 'deliver' && typeof v === 'string'))
      faults.push(`"${key}" must be one of: ${spec.oneOf.join(', ')}`)
    if (v !== undefined) value[key] = v
  }
  return faults.length ? { ok: false, faults } : { ok: true, value }
}

show('5.', JSON.stringify(read(SPAWN_SCHEMA, { at: 'text/bridge', tools: 'bash, sys_kill' })))
show('5.', JSON.stringify(read(SPAWN_SCHEMA, {})))
/** And the SAME declaration is the reference manual: */
show('5.', `docs from the schema: ${Object.entries(SPAWN_SCHEMA).map(([k, s]) => `${k}${s.required ? '*' : ''}`).join(', ')}`)

// ── 6. AoS vs SoA ──────────────────────────────────────────────────────────

/**
 * Array of Structs reads naturally. Struct of Arrays is faster to scan on
 * one field, packs into typed arrays, and serializes column-wise (which is
 * why every analytics format is columnar). Choose by ACCESS PATTERN, not
 * by taste: if you mostly touch one field across many records, SoA wins.
 */
const aos = [
  { hash: 'h1', seq: 0, size: 120 },
  { hash: 'h2', seq: 1, size: 340 },
  { hash: 'h3', seq: 2, size: 90 },
]
const soa = {
  hash: ['h1', 'h2', 'h3'],
  seq: Int32Array.from([0, 1, 2]),
  size: Int32Array.from([120, 340, 90]),
}

const totalAoS = aos.reduce((n, b) => n + b.size, 0)
let totalSoA = 0
for (let i = 0; i < soa.size.length; i++) totalSoA += soa.size[i] // one contiguous scan
show('6.', `AoS total=${totalAoS} SoA total=${totalSoA}`, `SoA column is a typed array: ${soa.size.constructor.name}`)

// ── 7. normalization: entities + indexes ───────────────────────────────────

/**
 * Store each fact ONCE, keyed by id; derive every lookup. An index is a
 * cache — declare it as such, and give it a rebuild (see 08-relational-core).
 */
const db = {
  blocks: new Map([
    ['h1', { hash: 'h1', by: 'root', type: 'user' }],
    ['h2', { hash: 'h2', by: 'bridge', type: 'assistant' }],
    ['h3', { hash: 'h3', by: 'root', type: 'assistant' }],
  ]),
}

/** Derived, on demand — never stored beside the truth. */
const byAuthor = (d) => Object.groupBy([...d.blocks.values()], (b) => b.by)
const rebuildIndex = (d) => new Map(Object.entries(byAuthor(d)).map(([k, v]) => [k, v.map((b) => b.hash)]))

show('7.', JSON.stringify([...rebuildIndex(db)]))
show('7.', 'index it LATE: an index built before the access pattern is known is a guess with maintenance cost')

// ── 8. entity-component ────────────────────────────────────────────────────

/**
 * Composition by data. An entity is an id; a component is a plain record
 * in a table. Behaviour is a system that scans the tables it cares about.
 * This is the data-oriented answer to mixins (01 §7): no class graph at all.
 */
const world = {
  named: new Map([['e1', { name: 'bridge' }], ['e2', { name: 'helper' }]]),
  process: new Map([['e1', { pid: 4242 }]]),
  stepped: new Map([['e2', { law: 'be brief' }]]),
}

const system = (w) =>
  [...w.named].map(([id, n]) => ({
    id,
    name: n.name,
    kind: w.process.has(id) ? 'process' : w.stepped.has(id) ? 'agent' : 'inert',
  }))
show('8.', JSON.stringify(system(world)))
show('8.', 'adding a capability is adding a TABLE — no class touched, no hierarchy re-drawn')

// ── 9. the pipeline as data ────────────────────────────────────────────────

const PIPELINE = [
  { name: 'floor', run: (bs) => bs.slice(bs.findIndex((b) => b.floor) === -1 ? 0 : bs.findIndex((b) => b.floor)) },
  { name: 'drop-stale', run: (bs) => bs.filter((b) => !b.stale) },
  { name: 'render', run: (bs) => bs.map(render) },
]
const runPipeline = (pipeline, input) => pipeline.reduce((v, p) => p.run(v), input)
show('9.', JSON.stringify(runPipeline(PIPELINE, [{ type: 'user', payload: 'old' }, { type: 'user', payload: 'floor', floor: true }, { type: 'user', payload: 'stale', stale: true }])))
show('9.', `bisectable: ${JSON.stringify(runPipeline(PIPELINE.slice(0, 2), [{ type: 'user', payload: 'x', stale: true }]))}`)

// ── 10. configuration as data, and no silent defaults ──────────────────────

/**
 * Every knob in one frozen object, each with a stated unit and a reason.
 * A magic number inside a function is a decision nobody can find.
 */
const BUDGETS = Object.freeze({
  block: 8_000, // chars per read page — one page must fit a window
  depth: 4, // call nesting — deeper is almost always a loop
  rewake: 30_000, // ms before an unpaid drain knocks again; doubles while it lasts
  lines: 16, // concurrent detached runs
})
show('10.', JSON.stringify(BUDGETS))

/** A lookup that returns undefined for an unknown key is a silent default
 *  waiting to be blamed on something else. State the miss. */
const budget = (name) => {
  if (!(name in BUDGETS)) throw new Error(`no budget named "${name}" — known: ${Object.keys(BUDGETS).join(', ')}`)
  return BUDGETS[name]
}
try {
  budget('timeout')
} catch (e) {
  show('10.', e.message)
}

// ── 11. the traps ──────────────────────────────────────────────────────────

/**
 * TRAP 1 — stringly-typed data. `{ type: 'user' }` with the spelling
 *   scattered across twenty files. Cure: constructors (§2) or a frozen
 *   const map; the spelling then exists ONCE.
 *
 * TRAP 2 — a table that needs a comment to be read is a switch with extra
 *   indirection. If a row cannot state its law in one line (§3), the
 *   behaviour is not really tabular.
 *
 * TRAP 3 — over-normalizing. Splitting into six tables before any query
 *   exists costs joins forever and buys nothing. Normalize when a fact
 *   starts being written in two places.
 *
 * TRAP 4 — data that must stay in step with code. A schema in a JSON file
 *   and a validator in JS is two truths. Generate one from the other, or
 *   keep the schema in the same module as its reader.
 *
 * TRAP 5 — functions in "data". The moment a table holds closures it stops
 *   being serializable — which is fine (this file does it deliberately),
 *   but it means the table can no longer cross a wire. Know which kind you
 *   are building: interpretable data, or a dispatch table.
 */
show('11.', 'traps documented above')

console.log(out.join('\n'))
export { advance, BUDGETS, Effect, MACHINE, match, read, REGIONS, RENDER, render, runPipeline, SPAWN_SCHEMA }
