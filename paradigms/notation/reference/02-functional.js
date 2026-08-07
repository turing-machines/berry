/**
 * ═══════════════════════════════════════════════════════════════════════
 *  02 — FUNCTIONAL NOTATION: every construct, in one file
 * ═══════════════════════════════════════════════════════════════════════
 *
 *  1  purity, referential transparency, and what breaks it
 *  2  first-class functions, closures, higher-order functions
 *  3  currying, partial application, point-free style
 *  4  composition: pipe, compose, flow — and where they stop helping
 *  5  immutability: spread, structural sharing, persistent updates
 *  6  the collection vocabulary + iterator helpers (lazy, Node 22+)
 *  7  reduce as the universal fold; transducers
 *  8  Maybe / Either / Result — errors as values
 *  9  lenses and functional updates of deep structures
 * 10  memoization, laziness, thunks
 * 11  recursion: accumulators, trampolines, generators instead of stacks
 * 12  algebra: semigroup, monoid, foldMap — and why it is not abstract nonsense
 * 13  do-notation with generators (the JS answer to monad syntax)
 * 14  effects as data (the bridge to functional core / imperative shell)
 * 15  the traps: over-currying, point-free illegibility, lazy leaks
 *
 *  Run: node paradigms/notation/reference/02-functional.js
 */

const out = []
const show = (s, ...v) => out.push(`${s} ${v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`)

// ── 1. purity ──────────────────────────────────────────────────────────────

/**
 * Pure: same input → same output, no observable effect. The value is not
 * moral — it is that a pure function is REPLAYABLE, testable without
 * setup, cacheable, and safe to run in a simulator.
 *
 * The four common purity breaks, all of which are also determinism breaks:
 * ambient time, ambient randomness, ambient I/O, and shared mutable state.
 */
const pure = (blocks) => blocks.filter((b) => b.type === 'user').length

// Impure — and note that it is impure in a way no type system here catches.
let ambient = 0
const impure = (blocks) => (ambient += blocks.length)

show('1.', `pure twice: ${pure([{ type: 'user' }])} ${pure([{ type: 'user' }])}`)
show('1.', `impure twice: ${impure([1])} ${impure([1])} ← the same call, two answers`)

// ── 2. first-class functions, closures, HOFs ───────────────────────────────

/** A closure is state with a door: the variable lives, the reference does not. */
const makeCounter = (start = 0) => {
  let n = start
  return { inc: () => ++n, get: () => n }
}

/** A higher-order function takes and/or returns functions. */
const around = (fn, before, after) => (...args) => (before(...args), after(fn(...args)))

const counter = makeCounter(10)
counter.inc()
show('2.', `closure: ${counter.get()}`, `HOF: ${around((x) => x * 2, () => {}, (r) => `=${r}`)(21)}`)

// ── 3. currying, partial application, point-free ───────────────────────────

/** Curry: one argument at a time. Useful because it makes every function
 *  a configuration site. Auto-curry via arity is clever and usually worse
 *  than writing the arrows by hand. */
const curry = (fn) => {
  const collect = (got) => (...more) => (got.length + more.length >= fn.length ? fn(...got, ...more) : collect([...got, ...more]))
  return collect([])
}

const laid = curry((prefix, key, value) => ({ key: `${prefix}${key}`, value }))
const tool = laid('tools/')
show('3.', tool('bash')({ params: {} }))

/** Partial application: fix some arguments, leave the rest. */
const partial = (fn, ...fixed) => (...rest) => fn(...fixed, ...rest)
const isType = (t, b) => b.type === t
const isUser = partial(isType, 'user')
show('3.', `partial: ${isUser({ type: 'user' })}`)

/** Point-free (tacit): define by composition, never naming the argument.
 *  Good in short chains; illegible past three — see the traps in 15. */
const prop = (k) => (o) => o[k]
const eq = (v) => (x) => x === v
const typeIsUser = (b) => eq('user')(prop('type')(b))
show('3.', `point-free: ${typeIsUser({ type: 'user' })}`)

// ── 4. composition ─────────────────────────────────────────────────────────

const pipe = (...fns) => (x) => fns.reduce((v, f) => f(v), x)
const compose = (...fns) => (x) => fns.reduceRight((v, f) => f(v), x)

/** pipe reads in execution order — prefer it. compose reads like math. */
const summarize = pipe(
  (bs) => bs.filter((b) => b.type !== 'call'),
  (bs) => bs.map((b) => b.payload),
  (ps) => ps.join(' | '),
)
show('4.', summarize([{ type: 'user', payload: 'hi' }, { type: 'call', payload: 'x' }, { type: 'assistant', payload: 'ok' }]))
show('4.', `compose is pipe backwards: ${compose((x) => x + '!', (x) => x.toUpperCase())('done')}`)

// ── 5. immutability ────────────────────────────────────────────────────────

/** Spread is a SHALLOW copy — the classic bug is thinking otherwise. */
const state = Object.freeze({ tools: Object.freeze({ bash: { v: 1 } }), law: 'be brief' })
const amended = { ...state, law: 'be brief, cite blocks' } // new object, SAME tools reference

/** A persistent update: copy only the path you touch (structural sharing). */
const setIn = (obj, [head, ...rest], value) =>
  rest.length === 0 ? { ...obj, [head]: value } : { ...obj, [head]: setIn(obj[head] ?? {}, rest, value) }

const updated = setIn(state, ['tools', 'bash', 'v'], 2)
show('5.', `shared subtree: ${amended.tools === state.tools}`, `path copied: ${updated.tools !== state.tools}`, `untouched sibling shared: ${updated.law === state.law}`)

/** Arrays: the non-mutating quartet (ES2023) — never .sort() a shared array. */
const blocks = [3, 1, 2]
show('5.', `toSorted=${blocks.toSorted()}`, `original untouched=${blocks}`, `with=${blocks.with(0, 9)}`, `toReversed=${blocks.toReversed()}`)

// ── 6. the collection vocabulary, and LAZY iterator helpers ────────────────

const nums = [1, 2, 3, 4, 5, 6]
show('6.', `map/filter/reduce: ${nums.filter((n) => n % 2).map((n) => n * 10).reduce((a, b) => a + b, 0)}`)
show('6.', `flatMap: ${[[1, 2], [3]].flatMap((x) => x)}`, `groupBy: ${JSON.stringify(Object.groupBy(nums, (n) => (n % 2 ? 'odd' : 'even')))}`)

/** Iterator helpers: the same vocabulary, LAZY — nothing runs until pulled.
 *  This is how you map over an infinite or expensive source. */
function* naturals() {
  for (let n = 1; ; n++) yield n
}
const firstThreeSquares = naturals().map((n) => n * n).filter((n) => n % 2 === 1).take(3).toArray()
show('6.', `lazy pipeline over an INFINITE source: ${firstThreeSquares}`)

/** Set algebra, without loops (ES2025). */
const held = new Set(['bash', 'recall'])
const asked = new Set(['bash', 'web'])
show('6.', `union=${[...held.union(asked)]}`, `intersection=${[...held.intersection(asked)]}`, `difference=${[...asked.difference(held)]}`)

// ── 7. reduce as the universal fold; transducers ───────────────────────────

/** Every collection operation is a fold. Knowing this is what lets you
 *  write ONE walk over a log and derive many views from it. */
const foldl = (fn, seed, xs) => xs.reduce(fn, seed)
show('7.', `fold to an image: ${JSON.stringify(foldl((img, c) => (c.value === null ? (delete img[c.key], img) : { ...img, [c.key]: c.value }), {}, [
  { key: 'a', value: 1 },
  { key: 'b', value: 2 },
  { key: 'a', value: null },
]))}`)

/**
 * TRANSDUCERS: composable transformations independent of the collection.
 * map/filter as reducer-transformers, so one pass does the work of three
 * and the same pipeline runs over an array, a stream, or a channel.
 */
const mapping = (f) => (step) => (acc, x) => step(acc, f(x))
const filtering = (p) => (step) => (acc, x) => (p(x) ? step(acc, x) : acc)
const transduce = (xf, step, seed, xs) => xs.reduce(xf(step), seed)

/**
 * THE TRANSDUCER GOTCHA: transformers wrap the STEP, so they compose in
 * the mirror of ordinary functions. `compose(filtering, mapping)` runs
 * filter-then-map on the data; writing `pipe` here silently maps first and
 * filters the already-mapped value — which is a different program that
 * still returns numbers, so nothing complains.
 */
const xform = compose(filtering((n) => n % 2 === 0), mapping((n) => n * 100))
show('7.', `transduced in ONE pass: ${transduce(xform, (a, x) => [...a, x], [], nums)}`)
show('7.', `written with pipe by mistake: ${transduce(pipe(filtering((n) => n % 2 === 0), mapping((n) => n * 100)), (a, x) => [...a, x], [], nums)} ← maps first, filter sees 100,200,…`)

// ── 8. Maybe / Either / Result: errors as values ───────────────────────────

const Some = (value) => ({ tag: 'some', value })
const None = { tag: 'none' }
const maybe = (r, { some, none }) => (r.tag === 'some' ? some(r.value) : none())

const Ok = (value) => ({ ok: true, value })
const Err = (fault) => ({ ok: false, fault })
const bind = (r, fn) => (r.ok ? fn(r.value) : r) // the monadic step
const mapOk = (r, fn) => (r.ok ? Ok(fn(r.value)) : r)

const findBlock = (tape, at) => (at in tape ? Ok(tape[at]) : Err(`nothing named "${at}" — known: ${Object.keys(tape).join(', ')}`))
const decode = (b) => (typeof b === 'string' ? Ok(b.toUpperCase()) : Err('not text'))

const tape = { 'text/a': 'hello' }
show('8.', JSON.stringify(bind(findBlock(tape, 'text/a'), decode)))
show('8.', JSON.stringify(bind(findBlock(tape, 'ghost'), decode)), '← the failure short-circuits, untouched')
show('8.', `maybe: ${maybe(Some(5), { some: (v) => `got ${v}`, none: () => 'nothing' })} / ${maybe(None, { some: () => 'x', none: () => 'nothing' })}`)

// ── 9. lenses ──────────────────────────────────────────────────────────────

/**
 * A lens is a first-class, composable "path into a structure" — a getter
 * and a setter that travel together. Worth it exactly when the same deep
 * path is read and written in many places.
 */
const lens = (get, set) => ({ get, set })
const lensProp = (k) => lens((o) => o[k], (v, o) => ({ ...o, [k]: v }))
const composeLens = (a, b) => lens((o) => b.get(a.get(o)), (v, o) => a.set(b.set(v, a.get(o)), o))

const view = (l, o) => l.get(o)
const setL = (l, v, o) => l.set(v, o)
const over = (l, fn, o) => l.set(fn(l.get(o)), o)

const bashVersion = composeLens(composeLens(lensProp('tools'), lensProp('bash')), lensProp('v'))
show('9.', `view=${view(bashVersion, state)}`, `over=${JSON.stringify(view(bashVersion, over(bashVersion, (n) => n + 1, state)))}`)
show('9.', `original untouched=${view(bashVersion, state)}`, `set=${view(bashVersion, setL(bashVersion, 9, state))}`)

// ── 10. memoization, laziness, thunks ──────────────────────────────────────

/** Memoization is only CORRECT for pure functions — that is the whole rule. */
const memoize = (fn, key = (...a) => JSON.stringify(a)) => {
  const cache = new Map()
  return (...args) => {
    const k = key(...args)
    if (!cache.has(k)) cache.set(k, fn(...args))
    return cache.get(k)
  }
}

let calls = 0
const slowFold = memoize((n) => (calls++, n * 2))
slowFold(21)
slowFold(21)
show('10.', `memoized: value=${slowFold(21)} computations=${calls}`)

/** A thunk: a deferred value. Laziness in the small. */
const thunk = (fn) => {
  let done = false
  let value
  return () => (done ? value : ((value = fn()), (done = true), value))
}
const lazy = thunk(() => (show('10.', 'the thunk ran exactly once'), 'computed'))
lazy()
show('10.', `second call: ${lazy()}`)

// ── 11. recursion without blowing the stack ────────────────────────────────

/** Accumulator style — but JS has NO tail-call elimination in V8. */
const sumTo = (n, acc = 0) => (n === 0 ? acc : sumTo(n - 1, acc + n))
show('11.', `plain recursion (small n only): ${sumTo(1000)}`)

/** TRAMPOLINE: return a thunk instead of recursing; a loop runs them. */
const trampoline = (fn) => (...args) => {
  let result = fn(...args)
  while (typeof result === 'function') result = result()
  return result
}
const sumBig = trampoline(function step(n, acc = 0) {
  return n === 0 ? acc : () => step(n - 1, acc + n)
})
show('11.', `trampolined 1e6 deep: ${sumBig(1_000_000)}`)

/** Or: a generator, which is a stack you control. */
function* walk(node) {
  yield node.value
  for (const c of node.children ?? []) yield* walk(c)
}
show('11.', `generator recursion: ${[...walk({ value: 1, children: [{ value: 2, children: [{ value: 3 }] }] })]}`)

// ── 12. algebra: semigroup, monoid, foldMap ────────────────────────────────

/**
 * Not abstract nonsense: a monoid is "a combine + an empty that obey
 * associativity", and it is the precise condition under which you may
 * PARALLELIZE or STREAM a fold. If your aggregation is a monoid, it can be
 * split across workers; if it is not, it cannot.
 */
const monoid = (empty, concat) => ({ empty, concat })
const Sum = monoid(0, (a, b) => a + b)
const Max = monoid(-Infinity, (a, b) => Math.max(a, b))
const ArrayM = monoid([], (a, b) => [...a, ...b])
const ObjM = monoid({}, (a, b) => ({ ...a, ...b }))

const foldMap = (M, fn, xs) => xs.reduce((acc, x) => M.concat(acc, fn(x)), M.empty)
show('12.', `sum=${foldMap(Sum, (b) => b.size, [{ size: 3 }, { size: 4 }])}`, `max=${foldMap(Max, (b) => b.size, [{ size: 3 }, { size: 9 }])}`)
show('12.', `image via monoid: ${JSON.stringify(foldMap(ObjM, (c) => ({ [c.key]: c.value }), [{ key: 'a', value: 1 }, { key: 'a', value: 2 }]))}`)
show('12.', `associativity is the licence to split: ${Sum.concat(Sum.concat(1, 2), 3) === Sum.concat(1, Sum.concat(2, 3))}`)

// ── 13. do-notation with generators ────────────────────────────────────────

/**
 * JS has no `do` blocks, but a generator IS one: `yield` is the bind, and
 * a small runner threads the effect type. This is exactly how async/await
 * works for Promises — the same trick, done by the engine.
 */
const runResult = (genFn) => (...args) => {
  const it = genFn(...args)
  const step = (input) => {
    const { value, done } = it.next(input)
    if (done) return Ok(value)
    return value.ok ? step(value.value) : value // short-circuit on Err
  }
  return step()
}

const program = runResult(function* (at) {
  const block = yield findBlock(tape, at)
  const text = yield decode(block)
  return `${at} → ${text}`
})

show('13.', JSON.stringify(program('text/a')))
show('13.', JSON.stringify(program('ghost')), '← same code, failure carried without a single if')

// ── 14. effects as data ────────────────────────────────────────────────────

/**
 * The bridge to `03-functional-core`: a pure function returns a DESCRIPTION
 * of what should happen; an impure runner performs it. Everything above
 * (composition, Result, folds) then applies to your effects too.
 */
const write = (to, bytes) => ({ effect: 'write', to, bytes })
const speak = (words) => ({ effect: 'say', words })

const decide = (state, event) =>
  event.kind === 'ask'
    ? { state: { ...state, asked: state.asked + 1 }, effects: [speak(`heard ${event.words}`), write('log.txt', event.words)] }
    : { state, effects: [] }

const decided = decide({ asked: 0 }, { kind: 'ask', words: 'hello' })
show('14.', JSON.stringify(decided.effects), '← assertable without a single mock')

// ── 15. the traps ──────────────────────────────────────────────────────────

/**
 * TRAP 1 — over-currying. `curry` everywhere makes stack traces useless and
 *   arity errors silent (a missing argument returns a FUNCTION, not an
 *   error). Curry deliberately, at configuration sites.
 *
 * TRAP 2 — point-free illegibility. `pipe(prop('a'), map(prop('b')), ...)`
 *   past three stages is write-only code. Name the intermediate.
 *
 * TRAP 3 — lazy leaks. An unconsumed lazy pipeline holds its source alive;
 *   an infinite iterator without `take` hangs with no stack to show for it.
 *
 * TRAP 4 — "immutable" that is shallow. `{...state}` shares every nested
 *   object. Either freeze deeply or copy the path (section 5).
 *
 * TRAP 5 — memoizing something impure. The cache turns a live read into a
 *   stale answer, and the bug appears hours later, in another module.
 *
 * TRAP 6 — reduce as a puzzle. If a reducer needs a comment to explain the
 *   accumulator, a for-of loop is the better notation. Style is not a virtue.
 */
show('15.', 'the traps are documented above — read them once, recognize them forever')

console.log(out.join('\n'))
export { bind, compose, curry, Err, foldMap, lens, memoize, monoid, Ok, partial, pipe, setIn, trampoline, transduce }
