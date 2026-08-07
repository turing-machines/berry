/**
 * ═══════════════════════════════════════════════════════════════════════
 *  03 — PROCEDURAL / IMPERATIVE NOTATION: every construct, in one file
 * ═══════════════════════════════════════════════════════════════════════
 *
 *  1  declarations: const/let, TDZ, scope, hoisting, shadowing
 *  2  every loop JavaScript has, and which to reach for
 *  3  labels, break, continue — the only structured "goto" left
 *  4  switch: fallthrough, grouping, and why a table often beats it
 *  5  guard clauses and early return (the anti-pyramid)
 *  6  destructuring, defaults, rest/spread in parameters
 *  7  mutation done deliberately: buffers, in-place algorithms, swaps
 *  8  a hand-written state machine (the honest imperative one)
 *  9  try / catch / finally, rethrow, error codes vs types
 * 10  resource management: try/finally, `using`, Symbol.dispose (Node 24)
 * 11  operators worth knowing: ??, ?., ??=, &&=, ||=, comma, void, label+block
 * 12  typed arrays and byte-level work
 * 13  the traps: var, ==, floating point, iteration order, off-by-one
 *
 *  Run: node paradigms/notation/reference/03-procedural.js
 */

const out = []
const show = (s, ...v) => out.push(`${s} ${v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`)

// ── 1. declarations, scope, TDZ ────────────────────────────────────────────

const CONSTANT = 'rebinding refused; the VALUE is still mutable if it is an object'
let mutable = 0
mutable += 1

{
  // Block scope is real for let/const. `var` ignores it — see the traps.
  const inner = 'invisible outside this block'
  show('1.', inner.slice(0, 9))
}

try {
  // Temporal Dead Zone: the binding exists but is unreachable before its
  // declaration — a ReferenceError, not `undefined`. This is a FEATURE:
  // it turns a whole class of ordering bugs into a loud crash.
  // eslint-disable-next-line no-use-before-define
  tdz
  // eslint-disable-next-line no-unused-vars
  const tdz = 1
} catch (e) {
  show('1.', `TDZ: ${e.constructor.name}`)
}

// Function declarations hoist entirely; arrow consts do not.
show('1.', hoisted(), `const=${CONSTANT.slice(0, 17)}`, `let=${mutable}`)
function hoisted() {
  return 'a function declaration is usable above its definition'
}

// ── 2. every loop ──────────────────────────────────────────────────────────

const blocks = [
  { type: 'user', payload: 'a' },
  { type: 'call', payload: 'b' },
  { type: 'assistant', payload: 'c' },
]

// classic for — when you need the index, a step other than 1, or to go backwards
let backwards = ''
for (let i = blocks.length - 1; i >= 0; i--) backwards += blocks[i].payload
show('2.', `for (backwards): ${backwards}`)

// for...of — the default. Works on any iterable, respects break.
let joined = ''
for (const b of blocks) joined += b.type[0]
show('2.', `for...of: ${joined}`)

// entries() when you need both
for (const [i, b] of blocks.entries()) if (i === 1) show('2.', `entries: index ${i} is ${b.type}`)

// for...in — KEYS of an object, including inherited ones. Almost always the
// wrong loop; use Object.keys/entries. Kept here because you will read it.
const image = { law: 'brief', tools: 2 }
const keys = []
for (const k in image) keys.push(k)
show('2.', `for...in: ${keys}`)

// while / do...while — when the count is not known up front
let budget = 3
let spins = 0
while (budget-- > 0) spins++
do spins++
while (false) // do...while always runs once: right for "at least one attempt"
show('2.', `while+do: ${spins}`)

// for await...of — see 05-async.js

// ── 3. labels: the structured goto ─────────────────────────────────────────

/**
 * A label + break is the one legitimate multi-level jump. The alternative
 * is a flag variable checked in two conditions, which is strictly worse:
 * more state, more places to get it wrong.
 */
let found = null
search: for (const b of blocks) {
  for (const ch of b.payload) {
    if (ch === 'c') {
      found = `${b.type}:${ch}`
      break search // leaves BOTH loops
    }
  }
}
show('3.', `labeled break: ${found}`)

let skipped = 0
outer: for (let i = 0; i < 3; i++) {
  for (let j = 0; j < 3; j++) {
    if (j === 1) continue outer // next i, not next j
    skipped++
  }
}
show('3.', `labeled continue: ${skipped}`)

// A labeled BLOCK (no loop) is also legal — an early exit from a section.
compute: {
  if (blocks.length === 0) break compute
  show('3.', 'labeled block: ran the section')
}

// ── 4. switch ──────────────────────────────────────────────────────────────

const describe = (block) => {
  switch (block.type) {
    // Deliberate grouping via fallthrough — the ONE good use.
    case 'user':
    case 'assistant':
      return 'conversation'
    case 'call': {
      // A block scope inside a case: without braces, `const` leaks across cases.
      const id = block.payload
      return `plumbing(${id})`
    }
    default:
      // Never a silent default: an unknown case must SAY it is unknown.
      return `unknown type "${block.type}"`
  }
}
show('4.', blocks.map(describe).join(' | '), `| ${describe({ type: 'meteor' })}`)

/** switch(true) — a chain of conditions with the shape of a switch. Legible
 *  for ladders; past five arms, a dispatch table (04-data-oriented) wins. */
const size = (n) => {
  switch (true) {
    case n < 100:
      return 'small'
    case n < 10_000:
      return 'medium'
    default:
      return 'large'
  }
}
show('4.', `switch(true): ${size(50)} ${size(5000)} ${size(1e6)}`)

// ── 5. guard clauses ───────────────────────────────────────────────────────

/**
 * The anti-pyramid: refuse early, then write the happy path flat. Every
 * guard states its own reason — a guard whose message is "invalid input"
 * teaches nothing and will be hit again tomorrow.
 */
const lay = (key, value, at) => {
  if (typeof key !== 'string' || !key) throw new TypeError('a cell needs a key — a path like "tools/<name>"')
  if (value === undefined && at === undefined)
    throw new TypeError(`sys_set("${key}") names neither a value nor an address — to clear it, say the absence: value: null`)
  if (key.startsWith('secret/') && at !== undefined) throw new TypeError('a secret enters by VALUE, never by address')
  return { key, value: value ?? null, ...(at ? { at } : {}) }
}
show('5.', JSON.stringify(lay('tools/bash', { params: {} })))
try {
  lay('tools/bash')
} catch (e) {
  show('5.', `guard taught: ${e.message.slice(0, 62)}…`)
}

// ── 6. destructuring, defaults, rest/spread ────────────────────────────────

const spawn = ({ at, name = `${at}@site`, tools = [], ...rest }, ...extra) => ({ at, name, tools, rest, extra })
show('6.', JSON.stringify(spawn({ at: 'text/bridge', deliver: 'here' }, 'x', 'y')))

// nested + renaming + array holes + swap
const {
  rest: { deliver: where },
} = spawn({ at: 'a', deliver: 'none' })
const [, second = 'default'] = ['first']
let x = 1
let y = 2
;[x, y] = [y, x] // the idiomatic swap, no temp variable
show('6.', `nested+renamed=${where}`, `array default=${second}`, `swapped=${x},${y}`)

// ── 7. deliberate mutation ─────────────────────────────────────────────────

/**
 * Imperative is not a sin. Local mutation inside a function that RETURNS a
 * fresh value is invisible to callers and often the clearest, fastest code.
 * The rule: mutation must not escape. Mutating an argument is the line.
 */
const buildIndex = (items) => {
  const index = new Map() // local, mutable, never shared
  for (const item of items) {
    const bucket = index.get(item.type)
    if (bucket) bucket.push(item.payload)
    else index.set(item.type, [item.payload])
  }
  return index // handed out only when finished
}
show('7.', JSON.stringify([...buildIndex(blocks)]))

// In-place reverse: O(1) memory. Correct when you own the array.
const reverseInPlace = (arr) => {
  for (let i = 0, j = arr.length - 1; i < j; i++, j--) [arr[i], arr[j]] = [arr[j], arr[i]]
  return arr
}
show('7.', `in-place: ${reverseInPlace([1, 2, 3, 4])}`)

// A string builder: push to an array, join once. Repeated `+=` in a hot
// loop allocates a new string every time.
const lines = []
for (const b of blocks) lines.push(`${b.type}: ${b.payload}`)
show('7.', `builder: ${lines.join(' / ')}`)

// ── 8. a hand-written state machine ────────────────────────────────────────

/**
 * The honest imperative version of 10-statecharts. Note the default case:
 * an undrawn transition FAULTS. A state machine whose unknown event is a
 * silent no-op is where "it just did nothing" bugs live.
 */
const step = (state, event) => {
  switch (state) {
    case 'waiting':
      if (event === 'mail') return 'stepping'
      break
    case 'stepping':
      if (event === 'drained') return 'waiting'
      if (event === 'call') return 'syncing'
      break
    case 'syncing':
      if (event === 'returned' || event === 'budget') return 'stepping'
      break
    case 'closed':
      break
    default:
      throw new Error(`unknown state "${state}"`)
  }
  if (event === 'kill') return 'closed'
  throw new Error(`"${event}" is not lawful in "${state}"`)
}

let st = 'waiting'
for (const e of ['mail', 'call', 'returned', 'drained']) st = step(st, e)
show('8.', `ran to: ${st}`)
try {
  step('waiting', 'returned')
} catch (e) {
  show('8.', `undrawn refused: ${e.message}`)
}

// ── 9. try / catch / finally ───────────────────────────────────────────────

const risky = (mode) => {
  const trail = []
  try {
    trail.push('try')
    if (mode === 'throw') throw new RangeError('boom')
    if (mode === 'return') return trail.concat('early return').join('>')
    return trail.concat('ok').join('>')
  } catch (e) {
    // Optional binding (`catch {}`) when you do not need the error.
    trail.push(`caught ${e.constructor.name}`)
    if (mode === 'rethrow') throw new Error('wrapped', { cause: e }) // never lose the cause
    return trail.join('>')
  } finally {
    // ALWAYS runs — after return, after throw. Never `return` from finally:
    // it silently discards the exception that was in flight.
    trail.push('finally')
  }
}
show('9.', risky('ok'), '|', risky('throw'), '|', risky('return'))

// Error codes vs classes: a code is data (serializable, cross-process),
// a class is a type (instanceof, but realm-bound). Ports use codes.
const coded = Object.assign(new Error('address not found'), { code: 'ENOENT' })
show('9.', `code: ${coded.code}`, `isError: ${Error.isError(coded)}`)

// ── 10. resource management ────────────────────────────────────────────────

/** The classic: acquire outside the try, release in finally. */
const withLock = (name, fn) => {
  const lock = { name, held: true }
  try {
    return fn(lock)
  } finally {
    lock.held = false
  }
}
show('10.', `try/finally: ${JSON.stringify(withLock('tape', (l) => l.name))}`)

/**
 * `using` + Symbol.dispose (shipped in Node 24): the resource is released
 * at the end of the BLOCK, in reverse order of acquisition, on every exit
 * path — including a throw. It is `finally` you cannot forget to write.
 */
class Handle {
  constructor(name, log) {
    this.name = name
    this.log = log
    log.push(`open ${name}`)
  }
  [Symbol.dispose]() {
    this.log.push(`close ${this.name}`)
  }
}

const log = []
{
  using a = new Handle('a', log)
  using b = new Handle('b', log)
  log.push(`work with ${a.name}${b.name}`)
} // b closes, then a — reverse order, automatically
show('10.', `using: ${log.join(' → ')}`)

// `await using` exists too, for Symbol.asyncDispose — see 05-async.js.

// ── 11. operators worth knowing ────────────────────────────────────────────

const cfg = { retries: 0, name: '', nested: null }
show('11.', `?? (nullish, keeps 0 and ""): ${cfg.retries ?? 3} "${cfg.name ?? 'fallback'}"`)
show('11.', `|| (falsy, eats 0 and ""): ${cfg.retries || 3} "${cfg.name || 'fallback'}"`)
show('11.', `?. chain: ${cfg.nested?.deep?.value}`, `?.() call: ${cfg.onEvent?.('x')}`, `?.[] index: ${cfg.nested?.[0]}`)

const settings = { a: 0 }
settings.a ??= 9 // only if null/undefined → stays 0
settings.b ??= 9 // absent → assigned
settings.a ||= 5 // falsy → assigned
show('11.', `??= and ||=: ${JSON.stringify(settings)}`)

// comma operator: evaluate for effect, return the last. Idiomatic in
// arrow bodies where you want a statement without braces.
const tick = (n) => (n++, n * 2)
show('11.', `comma: ${tick(3)}`, `void: ${void 0}`, `exponent: ${2 ** 10}`, `chained compare needs &&: ${1 < 2 && 2 < 3}`)

// ── 12. typed arrays and bytes ─────────────────────────────────────────────

const bytes = new Uint8Array([104, 105]) // "hi"
const view = new DataView(bytes.buffer)
show('12.', `decoded: ${new TextDecoder().decode(bytes)}`, `byte0: ${view.getUint8(0)}`, `hex: ${Buffer.from(bytes).toString('hex')}`)
const big = new BigInt64Array([2n ** 40n])
show('12.', `BigInt64Array: ${big[0]}`, `Float16Array exists: ${typeof Float16Array === 'function'}`)

// ── 13. the traps ──────────────────────────────────────────────────────────

// TRAP 1 — `var` is function-scoped and hoisted as undefined. The classic
// closure-in-a-loop bug; `let` fixes it because it re-binds per iteration.
const varFns = []
for (var i = 0; i < 3; i++) varFns.push(() => i)
const letFns = []
for (let j = 0; j < 3; j++) letFns.push(() => j)
show('13.', `var closures: ${varFns.map((f) => f())}`, `let closures: ${letFns.map((f) => f())}`)

// TRAP 2 — `==` coerces. Use `===`, except the one idiom `x == null`
// which means "null or undefined" and is genuinely useful.
show('13.', `'' == 0: ${'' == 0}`, `null == undefined: ${null == undefined}`, `NaN === NaN: ${NaN === NaN}`, `Object.is(NaN,NaN): ${Object.is(NaN, NaN)}`)

// TRAP 3 — floating point. Money and hashes are integers or strings.
show('13.', `0.1+0.2 = ${0.1 + 0.2}`, `use integers: ${(0.1 * 10 + 0.2 * 10) / 10}`)

// TRAP 4 — object key ORDER. Integer-like keys sort numerically FIRST, no
// matter the insertion order. Any decision made while iterating an object
// is therefore not deterministic in the way you assumed. Map preserves
// insertion order for every key type — use it when order is semantic.
const surprising = { 2: 'b', 1: 'a', z: 'z', a: 'a' }
show('13.', `object key order: ${Object.keys(surprising)}`, `Map keeps insertion: ${[...new Map([['2', 'b'], ['1', 'a']]).keys()]}`)

// TRAP 5 — sort() is in-place AND lexicographic by default.
const nums = [10, 9, 1]
show('13.', `default sort: ${[...nums].sort()}`, `numeric: ${[...nums].sort((a, b) => a - b)}`)

// TRAP 6 — mutating an array while iterating it. Snapshot with [...arr]
// or iterate backwards when removing.

console.log(out.join('\n'))
export { buildIndex, describe, lay, step, withLock }
