/**
 * ═══════════════════════════════════════════════════════════════════════
 *  05 — ASYNCHRONOUS NOTATION: every construct, in one file
 * ═══════════════════════════════════════════════════════════════════════
 *
 *  1  the four generations: callback → promise → async/await → async iterator
 *  2  Promise constructors and combinators (all / allSettled / race / any)
 *  3  Promise.withResolvers — a promise you resolve from elsewhere
 *  4  error handling: await + try, unhandled rejections, the .catch trap
 *  5  sequential vs concurrent vs limited-concurrency
 *  6  cancellation: AbortController, AbortSignal.any/timeout, cleanup
 *  7  timers, the event loop, microtask vs macrotask ordering
 *  8  generators → async generators → for await...of
 *  9  backpressure: a bounded queue, and why unbounded is a memory leak
 * 10  events: EventEmitter, events.once, async iteration over an emitter
 * 11  async resource management: await using + Symbol.asyncDispose
 * 12  patterns: retry with backoff, timeout, debounce, mutex, worker pool
 * 13  the traps: forgotten await, floating promises, await in a loop,
 *      shared mutable state across awaits, promise leaks
 *
 *  Run: node paradigms/notation/reference/05-async.js
 */

import { EventEmitter, once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'

const out = []
const show = (s, ...v) => out.push(`${s} ${v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`)

// ── 1. the four generations ────────────────────────────────────────────────

/** GEN 1 — callback with the node convention: (err, value), error FIRST. */
const readCallback = (name, cb) => queueMicrotask(() => (name ? cb(null, `bytes of ${name}`) : cb(new Error('no name'))))

/** GEN 2 — promise: a value that will exist, composable and returnable. */
const readPromise = (name) => new Promise((resolve, reject) => readCallback(name, (e, v) => (e ? reject(e) : resolve(v))))

/** GEN 3 — async/await: the same promise, written as a straight line. */
const readAwait = async (name) => `${await readPromise(name)} (awaited)`

/** GEN 4 — async iterator: MANY values over time, with backpressure. */
async function* readMany(names) {
  for (const n of names) yield await readPromise(n)
}

show('1.', await readAwait('a.txt'))
for await (const chunk of readMany(['x', 'y'])) show('1.', `streamed: ${chunk}`)

// ── 2. combinators ─────────────────────────────────────────────────────────

const ok = (v, ms = 1) => sleep(ms).then(() => v)
const bad = (m, ms = 1) => sleep(ms).then(() => Promise.reject(new Error(m)))

show('2.', `all (fails fast): ${await Promise.all([ok(1), ok(2)])}`)
show('2.', `allSettled (never rejects): ${JSON.stringify((await Promise.allSettled([ok(1), bad('x')])).map((r) => r.status))}`)
show('2.', `race (first SETTLED, win or lose): ${await Promise.race([ok('fast', 1), ok('slow', 50)])}`)
show('2.', `any (first FULFILLED, ignores failures): ${await Promise.any([bad('a'), ok('survivor', 5)])}`)
try {
  await Promise.any([bad('a'), bad('b')])
} catch (e) {
  show('2.', `any with none: ${e.constructor.name} carrying ${e.errors.length} causes`)
}

/** Static helpers, and the rule: Promise.resolve on a promise is a no-op. */
show('2.', `resolve/reject/try: ${await Promise.resolve(7)}`, `already a promise passes through: ${(await Promise.resolve(ok(8))) === 8}`)

// ── 3. Promise.withResolvers ───────────────────────────────────────────────

/**
 * The deferred, standardized. Use when the thing that resolves the promise
 * is NOT inside the executor — an event, a message, a later reply.
 * Before this existed everyone wrote the same six-line helper.
 */
const gate = Promise.withResolvers()
queueMicrotask(() => gate.resolve('opened from outside'))
show('3.', await gate.promise)

// ── 4. error handling ──────────────────────────────────────────────────────

try {
  await bad('expected')
} catch (e) {
  show('4.', `await + try/catch: ${e.message}`)
}

/** .catch() RETURNS a promise — the recovery value flows on. */
show('4.', `catch as recovery: ${await bad('x').catch(() => 'fallback')}`)

/** THE TRAP: .catch(fn) attached to a promise you then ignore does nothing
 *  for the caller. And a rejection with no handler is an unhandled
 *  rejection — which in Node terminates the process by default. */
const floating = bad('nobody awaits me')
floating.catch(() => {}) // ← this line is what stops the crash
show('4.', 'a floating promise MUST be awaited or explicitly caught')

/** finally: cleanup on both paths, and it passes the value through. */
show('4.', `finally passes through: ${await ok('kept').finally(() => undefined)}`)

// ── 5. sequential vs concurrent vs limited ─────────────────────────────────

const work = (n) => sleep(5).then(() => n * 2)

// SEQUENTIAL: each await blocks the next. Correct when step N+1 needs N.
const seq = []
for (const n of [1, 2, 3]) seq.push(await work(n))

// CONCURRENT: start everything, then await. Correct when they are independent.
const conc = await Promise.all([1, 2, 3].map(work))

// LIMITED: the real-world one — concurrency with a ceiling.
const pool = async (items, limit, fn) => {
  const results = new Array(items.length)
  let next = 0
  const runner = async () => {
    while (next < items.length) {
      const i = next++
      results[i] = await fn(items[i], i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runner))
  return results
}
show('5.', `sequential=${seq} concurrent=${conc} pooled(limit 2)=${await pool([1, 2, 3, 4], 2, work)}`)

// ── 6. cancellation ────────────────────────────────────────────────────────

/**
 * There is no "kill a promise". Cancellation is COOPERATIVE: you pass a
 * signal, and the operation is responsible for honouring it. Anything that
 * takes time and does not take a signal cannot be cancelled — that is an
 * API defect, and it is worth refusing at review.
 */
const cancellable = async (signal) => {
  for (let i = 0; i < 100; i++) {
    signal.throwIfAborted() // the idiomatic check
    await sleep(1)
  }
  return 'finished'
}

const ac = new AbortController()
const running = cancellable(ac.signal).catch((e) => `stopped: ${e.name}`)
setTimeout(() => ac.abort(), 5)
show('6.', await running)

/** Composition: any of several reasons to stop, plus a deadline. */
const deadline = AbortSignal.timeout(10)
const user = new AbortController()
const both = AbortSignal.any([deadline, user.signal])
show('6.', `combined signal aborted after timeout: ${await sleep(30).then(() => both.aborted)}`)

/** Cleanup on abort — always remove the listener, or the signal leaks it. */
const withCleanup = (signal) => {
  const onAbort = () => cleanup()
  const cleanup = () => signal.removeEventListener('abort', onAbort)
  signal.addEventListener('abort', onAbort, { once: true })
  return cleanup
}
withCleanup(new AbortController().signal)()

// ── 7. the event loop: microtasks vs macrotasks ────────────────────────────

/**
 * The stable part of the order:
 *   1. the rest of the current synchronous code
 *   2. ALL microtasks (promise jobs, queueMicrotask) — drained to empty
 *   3. one macrotask (setTimeout / IO), then back to 2
 * A microtask that schedules a microtask can STARVE every timer.
 *
 * The UNSTABLE part, demonstrated below: where `process.nextTick` lands
 * relative to promise jobs depends on where you were standing when you
 * scheduled it. From a fresh macrotask the nextTick queue drains first;
 * from inside a promise continuation (anything after a top-level await)
 * the microtask drain already in progress finishes first. Both orders are
 * printed here from the same program. Never build correctness on this.
 */
const measure = (label) => {
  const order = []
  setTimeout(() => order.push('timeout'), 0)
  Promise.resolve().then(() => order.push('promise'))
  process.nextTick(() => order.push('nextTick'))
  order.push('sync')
  return sleep(5).then(() => show('7.', `${label}: ${order.join(' → ')}`))
}

await measure('from a promise continuation')
await new Promise((done) => setImmediate(() => measure('from a fresh macrotask ').then(done)))
show('7.', 'setImmediate runs in the check phase — after IO callbacks, before the next turn\'s timers')

// ── 8. generators → async generators ───────────────────────────────────────

/** A sync generator: a pausable function; `yield` is a two-way door. */
function* counter() {
  let n = 0
  while (true) {
    const step = yield ++n // the value passed to .next() lands here
    if (step === 'stop') return 'done'
    n += step ?? 0
  }
}
const it = counter()
show('8.', `generator: ${it.next().value} ${it.next(10).value} ${it.next('stop').value}`)

/** An async generator: pull-based, with backpressure built in. The consumer
 *  controls the rate — the producer cannot outrun it, because `yield`
 *  does not resume until the consumer asks again. */
async function* frames(n) {
  for (let i = 1; i <= n; i++) {
    await sleep(1)
    yield `frame ${i}`
  }
}
const collected = []
for await (const f of frames(3)) collected.push(f)
show('8.', collected.join(', '))

/** Array.fromAsync — the async cousin of Array.from. */
show('8.', `fromAsync: ${(await Array.fromAsync(frames(2))).length} frames`)

/** Early exit calls .return() on the iterator — so a generator's `finally`
 *  IS its cleanup hook. This is how a stream closes when a consumer breaks. */
let closed = false
async function* withCleanupGen() {
  try {
    yield 1
    yield 2
  } finally {
    closed = true
  }
}
for await (const v of withCleanupGen()) break
show('8.', `break ran the generator's finally: ${closed}`)

// ── 9. backpressure: a bounded queue ───────────────────────────────────────

/**
 * An unbounded queue is a memory leak with a scheduler attached. A bounded
 * one makes the producer WAIT, which is the whole point: the slowest stage
 * sets the pace, and nothing silently piles up.
 */
class BoundedQueue {
  #items = []
  #waitingPush = []
  #waitingTake = []

  constructor(limit) {
    this.limit = limit
  }

  async push(item) {
    if (this.#items.length >= this.limit) {
      const { promise, resolve } = Promise.withResolvers()
      this.#waitingPush.push(resolve)
      await promise // the producer BLOCKS here — that is backpressure
    }
    this.#items.push(item)
    this.#waitingTake.shift()?.()
  }

  async take() {
    if (!this.#items.length) {
      const { promise, resolve } = Promise.withResolvers()
      this.#waitingTake.push(resolve)
      await promise
    }
    const item = this.#items.shift()
    this.#waitingPush.shift()?.()
    return item
  }

  get depth() {
    return this.#items.length
  }
}

const q = new BoundedQueue(2)
const produced = []
const producer = (async () => {
  for (let i = 1; i <= 5; i++) {
    await q.push(i)
    produced.push(i)
  }
})()
await sleep(2)
show('9.', `producer parked at depth ${q.depth} after producing ${produced.length} — it cannot run away`)
const taken = []
for (let i = 0; i < 5; i++) taken.push(await q.take())
await producer
show('9.', `drained: ${taken}`)

// ── 10. events ─────────────────────────────────────────────────────────────

const bus = new EventEmitter()
const heard = []
bus.on('block', (b) => heard.push(b))
bus.once('block', () => heard.push('(once)'))
bus.emit('block', 'first')
bus.emit('block', 'second')
show('10.', `on/once: ${heard}`)

/** events.once turns the next event into an awaitable — the bridge from
 *  callback-land to await-land, and it takes a signal for cancellation. */
setTimeout(() => bus.emit('ready', 'go'), 2)
show('10.', `await once: ${(await once(bus, 'ready'))[0]}`)

/** An emitter is a PUSH source; an async iterator is a PULL source. Adapting
 *  push → pull is exactly where you must decide a buffering policy: drop,
 *  coalesce, or block. Silence here is how unbounded memory growth begins. */

// ── 11. async resource management ──────────────────────────────────────────

class Connection {
  constructor(name, log) {
    this.name = name
    this.log = log
    log.push(`open ${name}`)
  }
  async [Symbol.asyncDispose]() {
    await sleep(1)
    this.log.push(`closed ${this.name}`)
  }
}

const rlog = []
{
  await using conn = new Connection('tape', rlog)
  rlog.push(`used ${conn.name}`)
} // awaited disposal at block exit, even on throw
show('11.', `await using: ${rlog.join(' → ')}`)

// ── 12. the patterns you will write anyway ─────────────────────────────────

/** RETRY with exponential backoff + jitter, and a retryable predicate.
 *  Retrying a non-retryable error is how one bad request becomes ten. */
const retry = async (fn, { attempts = 4, base = 2, retryable = () => true, random = () => 0.5 } = {}) => {
  let lastError
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn(i)
    } catch (e) {
      lastError = e
      if (!retryable(e) || i === attempts - 1) break
      await sleep(base * 2 ** i * (0.5 + random()))
    }
  }
  throw new Error(`gave up after ${attempts} attempts`, { cause: lastError })
}
let tries = 0
show('12.', `retry: ${await retry(async (i) => { tries++; if (i < 2) throw new Error('flaky'); return `ok after ${tries}` })}`)

/** TIMEOUT — as a signal, so the work actually stops. A Promise.race
 *  "timeout" leaves the loser RUNNING; that is the common mistake. */
const withTimeout = (fn, ms) => fn(AbortSignal.timeout(ms))
show('12.', `timeout: ${await withTimeout((s) => cancellable(s), 5).catch((e) => `aborted (${e.name})`)}`)

/** MUTEX — serialize access to something that cannot be shared. */
const mutex = () => {
  let tail = Promise.resolve()
  return (fn) => {
    const run = tail.then(fn, fn)
    tail = run.catch(() => {})
    return run
  }
}
const lock = mutex()
const trace = []
await Promise.all([
  lock(async () => {
    trace.push('A in')
    await sleep(3)
    trace.push('A out')
  }),
  lock(async () => {
    trace.push('B in')
    trace.push('B out')
  }),
])
show('12.', `mutex kept them apart: ${trace.join(' ')}`)

/** DEBOUNCE — collapse a burst into its last event. */
const debounce = (fn, ms) => {
  let t
  return (...a) => {
    clearTimeout(t)
    t = setTimeout(() => fn(...a), ms)
  }
}
let debounced = null
const bounce = debounce((v) => (debounced = v), 3)
bounce(1)
bounce(2)
bounce(3)
await sleep(10)
show('12.', `debounced to the last: ${debounced}`)

// ── 13. the traps ──────────────────────────────────────────────────────────

// TRAP 1 — the forgotten await. The function returns a Promise, and your
// `if (result)` is true for EVERY promise, including a rejected one.
const forgotten = ok(false)
show('13.', `a pending promise is always truthy: ${Boolean(forgotten)} while its value is ${await forgotten}`)

// TRAP 2 — await inside a loop when the iterations are independent: N×
// latency for nothing. Section 5 shows the three shapes; pick deliberately.

// TRAP 3 — shared mutable state across an await. Between `await` and the
// next line, ANY other task may have run. The value you read before the
// await may be stale after it.
let shared = 1
const racy = async () => {
  const before = shared
  await sleep(1)
  return `read ${before}, but it is now ${shared}` // ← the classic
}
const p = racy()
shared = 99
show('13.', `stale across await: ${await p}`)

// TRAP 4 — a promise nobody settles is a leak with no stack trace. Every
// withResolvers() needs an owner who guarantees a settle, on every path.

// TRAP 5 — `forEach` with an async callback: it returns immediately and
// nothing is awaited. Use for...of, or map + Promise.all.
const wrong = []
;[1, 2].forEach(async (n) => wrong.push(await work(n)))
show('13.', `forEach+async did not wait: collected ${wrong.length} so far`)

console.log(out.join('\n'))
export { BoundedQueue, debounce, mutex, pool, retry, withTimeout }
