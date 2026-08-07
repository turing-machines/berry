/**
 * ═══════════════════════════════════════════════════════════════════════
 *  06 — METAPROGRAMMING NOTATION: every construct, in one file
 * ═══════════════════════════════════════════════════════════════════════
 *
 *  Metaprogramming is where JavaScript stops being a language you write
 *  and becomes one you configure. Every construct here is powerful, and
 *  every one of them makes code harder to follow — so each section ends
 *  with the one legitimate reason to reach for it.
 *
 *  1  property descriptors: writable, enumerable, configurable
 *  2  Symbols: private-ish keys, the global registry, well-known symbols
 *  3  the iteration protocols, by hand
 *  4  generators as coroutines and as interpreters
 *  5  Proxy: the thirteen traps, and the three that matter
 *  6  Reflect: the Proxy default, and why it exists
 *  7  membranes — transitive proxying for a real boundary
 *  8  tagged templates: DSLs with safety at the seam
 *  9  WeakMap / WeakSet / WeakRef / FinalizationRegistry
 * 10  dynamic evaluation: import(), Function, and what NOT to do
 * 11  decorators — not in Node 24; the shape, and the alternative that is
 * 12  reflection over your own code: names, arity, source
 * 13  the traps
 *
 *  Run: node paradigms/notation/reference/06-metaprogramming.js
 */

const out = []
const show = (s, ...v) => out.push(`${s} ${v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}`)

// ── 1. property descriptors ────────────────────────────────────────────────

const block = {}
Object.defineProperty(block, 'hash', { value: '#abc', writable: false, enumerable: true, configurable: false })
Object.defineProperty(block, 'internal', { value: 'hidden from spread and JSON', enumerable: false })
Object.defineProperty(block, 'computed', { get: () => 'derived at read', enumerable: true })

show('1.', JSON.stringify(block), `spread drops non-enumerable: ${JSON.stringify({ ...block })}`)
show('1.', `descriptor: ${JSON.stringify(Object.getOwnPropertyDescriptor(block, 'hash'))}`)
show('1.', `keys=${Object.keys(block)} ownNames=${Object.getOwnPropertyNames(block)}`)

/** The legitimate reason: making a field non-writable or non-enumerable is
 *  a machine-checked statement of intent. Everything else is `#private`. */

// ── 2. Symbols ─────────────────────────────────────────────────────────────

const TAG = Symbol('berry.local') // unique, never equal to another Symbol('berry.local')
const GLOBAL = Symbol.for('berry.registry') // the registry: same key → SAME symbol, across realms

const tagged = { [TAG]: 'local', [GLOBAL]: 'cross-realm' }
show('2.', `Symbol keys are invisible to JSON and keys(): ${JSON.stringify(tagged)} ${Object.keys(tagged).length}`)
show('2.', `but findable: ${Object.getOwnPropertySymbols(tagged).map(String)}`)
show('2.', `registry identity: ${Symbol.for('berry.registry') === GLOBAL}`, `plain symbols differ: ${Symbol('x') === Symbol('x')}`)

/** The legitimate reasons: (a) a key that cannot collide with user data,
 *  (b) a cross-realm brand (Symbol.for), (c) the well-known protocol hooks
 *  from 01 §8. Symbols are NOT privacy — getOwnPropertySymbols finds them. */

// ── 3. the iteration protocols, by hand ────────────────────────────────────

const range = (from, to) => ({
  [Symbol.iterator]() {
    let n = from
    return {
      next: () => (n < to ? { value: n++, done: false } : { value: undefined, done: true }),
      // return() is called on break/throw — the cleanup hook.
      return: () => ({ done: true }),
    }
  },
})
show('3.', `hand-written iterator: ${[...range(1, 5)]}`)

const asyncSource = {
  async *[Symbol.asyncIterator]() {
    yield 'a'
    yield 'b'
  },
}
const got = []
for await (const v of asyncSource) got.push(v)
show('3.', `async protocol: ${got}`)

// ── 4. generators as coroutines and interpreters ───────────────────────────

/**
 * A generator is a function with a pause button, and `yield` passes values
 * BOTH ways. That makes it the cheapest interpreter in the language: the
 * generator states WHAT it wants; a runner decides HOW to get it. This is
 * exactly how async/await is built, and how the do-notation in 02 §13 works.
 */
const perform = (genFn, handlers) => (...args) => {
  const it = genFn(...args)
  const step = (input) => {
    const { value, done } = it.next(input)
    if (done) return value
    const handler = handlers[value.effect]
    if (!handler) throw new Error(`no handler for effect "${value.effect}" — known: ${Object.keys(handlers).join(', ')}`)
    return step(handler(value))
  }
  return step()
}

const program = perform(
  function* (name) {
    const bytes = yield { effect: 'read', from: name }
    yield { effect: 'log', text: `read ${bytes.length} bytes` }
    return bytes.toUpperCase()
  },
  {
    read: (e) => `bytes of ${e.from}`,
    log: (e) => show('4.', `  handler saw: ${e.text}`),
  },
)
show('4.', `algebraic-effects-by-generator: ${program('a.txt')}`)

// ── 5. Proxy ───────────────────────────────────────────────────────────────

/**
 * A Proxy intercepts operations on an object. There are thirteen traps;
 * three carry almost all real use: get, set, has. The rest exist for
 * completeness and for membranes (§7).
 */
const audited = (target, log) =>
  new Proxy(target, {
    get(t, prop, recv) {
      log.push(`get ${String(prop)}`)
      return Reflect.get(t, prop, recv)
    },
    set(t, prop, value, recv) {
      if (Object.isFrozen(t)) throw new TypeError(`"${String(prop)}" is on a frozen record`)
      log.push(`set ${String(prop)}`)
      return Reflect.set(t, prop, value, recv)
    },
    has(t, prop) {
      log.push(`has ${String(prop)}`)
      return Reflect.has(t, prop)
    },
    deleteProperty(t, prop) {
      log.push(`delete ${String(prop)} — REFUSED`)
      return false
    },
    ownKeys(t) {
      log.push('ownKeys')
      return Reflect.ownKeys(t)
    },
  })

const alog = []
const cfg = audited({ retries: 3 }, alog)
cfg.retries
cfg.timeout = 5
'retries' in cfg
Object.keys(cfg)
show('5.', `traps fired: ${alog.join(', ')}`)

/** A defaulting proxy — the "no silent miss" law, enforced structurally. */
const strict = (obj, what) =>
  new Proxy(obj, {
    get(t, p) {
      if (typeof p === 'string' && !(p in t) && p !== 'then')
        throw new Error(`no ${what} named "${p}" — known: ${Object.keys(t).join(', ')}`)
      return t[p]
    },
  })
try {
  strict({ bash: 1 }, 'tool').ghost
} catch (e) {
  show('5.', e.message)
}

/** THE INVARIANT RULE: a proxy may not lie about a non-configurable,
 *  non-writable property of its target — the engine checks and throws. */
const frozen = Object.freeze({ pinned: 'value' })
try {
  new Proxy(frozen, { get: () => 'lie' }).pinned
} catch (e) {
  show('5.', `proxy invariant enforced: ${e.constructor.name}`)
}

// ── 6. Reflect ─────────────────────────────────────────────────────────────

/**
 * Reflect is the set of "what the operation would have done by default",
 * as plain functions. Two reasons it exists: (a) inside a Proxy trap it is
 * the correct forwarding call, receiver and all, and (b) it returns
 * booleans where the old idioms threw or returned the value.
 */
show('6.', `Reflect.has=${Reflect.has({ a: 1 }, 'a')}`, `ownKeys=${Reflect.ownKeys({ a: 1, [TAG]: 2 }).map(String)}`)
show('6.', `defineProperty returns a boolean, not a throw: ${Reflect.defineProperty(Object.freeze({}), 'x', { value: 1 })}`)
class Made {
  constructor(v) {
    this.v = v
  }
}
show('6.', `construct: ${JSON.stringify(Reflect.construct(Made, [7]))}`, `apply: ${Reflect.apply(Math.max, null, [1, 9, 3])}`)

// ── 7. membranes ───────────────────────────────────────────────────────────

/**
 * A single Proxy guards one object; anything it RETURNS escapes the guard.
 * A membrane re-wraps every value crossing the boundary, so the whole
 * reachable graph stays attenuated. This is the real mechanism behind
 * capability boundaries (see paradigms/06-capabilities) and behind
 * revoking access to an object graph you already handed out.
 */
const membrane = (target, { onCross = () => {} } = {}) => {
  const wrapped = new WeakMap()
  const wrap = (value, path) => {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value
    if (wrapped.has(value)) return wrapped.get(value)
    const proxy = new Proxy(value, {
      get(t, p, r) {
        onCross(`${path}.${String(p)}`)
        return wrap(Reflect.get(t, p, r), `${path}.${String(p)}`)
      },
    })
    wrapped.set(value, proxy)
    return proxy
  }
  return wrap(target, 'root')
}

const crossings = []
const guarded = membrane({ deep: { deeper: { secret: 'value' } } }, { onCross: (p) => crossings.push(p) })
guarded.deep.deeper.secret
show('7.', `every hop was observed: ${crossings.join(' → ')}`)
show('7.', 'identity is preserved by the WeakMap: the same object always yields the same proxy')

// ── 8. tagged templates ────────────────────────────────────────────────────

/**
 * A tagged template gets the literal STRINGS and the interpolated VALUES
 * separately — which is precisely the information needed to make injection
 * impossible: the static parts are trusted, the dynamic parts never are.
 */
const sql = (strings, ...values) => ({
  text: strings.raw.join('?').trim(),
  values,
})
const name = "robert'); DROP TABLE blocks;--"
show('8.', JSON.stringify(sql`SELECT * FROM blocks WHERE by = ${name} AND seq > ${10}`))

/** The same shape for safe shell/HTML/log composition, and for DSLs: */
const redacted = (strings, ...values) =>
  strings.reduce((acc, s, i) => acc + s + (i < values.length ? `[${String(values[i]).length} chars redacted]` : ''), '')
show('8.', redacted`token=${'sk-abcdef123456'} user=${'alice'}`)

// ── 9. weak references ─────────────────────────────────────────────────────

/** WeakMap: metadata keyed by an object, that dies with the object. This is
 *  how you attach state to something you do not own, without a leak. */
const meta = new WeakMap()
const subject = { id: 1 }
meta.set(subject, { seen: 0 })
meta.get(subject).seen++
show('9.', `WeakMap metadata: ${JSON.stringify(meta.get(subject))}`, 'keys are not enumerable — by design, or you could observe GC')

/** WeakRef + FinalizationRegistry: a cache that does not keep its entries
 *  alive. Rarely correct. Collection timing is unspecified, so a cleanup
 *  callback may run late, or never. Never put a NEEDED effect here. */
const registry = new FinalizationRegistry((key) => void key)
const cached = new WeakRef({ big: 'payload' })
registry.register({}, 'demo-key')
show('9.', `WeakRef.deref() while alive: ${JSON.stringify(cached.deref())}`)
show('9.', 'FinalizationRegistry is a HINT, never a guarantee — close resources explicitly (see 05 §11)')

// ── 10. dynamic evaluation ─────────────────────────────────────────────────

/** import() — the only dynamic loading you should normally need. It is a
 *  promise, it participates in the module graph, and it is analyzable. */
const { join } = await import('node:path')
show('10.', `dynamic import(): ${join('paradigms', 'notation')}`, '— a promise, part of the module graph, statically analyzable')

/**
 * `new Function` compiles a string in the GLOBAL scope (no closure over
 * locals). `eval` compiles in the CURRENT scope and defeats every
 * optimization around it. Both execute whatever they are given — so with
 * model-authored or user-authored text, neither is a sandbox.
 *
 * If you must run foreign code in-process, the answer is Hardened
 * JavaScript (SES `lockdown()` + `Compartment`), which freezes the
 * primordials and gives the code ONLY what you endow — see
 * paradigms/06-capabilities. A `vm` context is isolation, not security.
 */
const adder = new Function('a', 'b', 'return a + b')
show('10.', `new Function: ${adder(2, 3)}`, 'it sees globals only — no closure over this file\'s locals')

// ── 11. decorators ─────────────────────────────────────────────────────────

/**
 * Stage-3 decorators are NOT in Node 24 — `@log` in source is a syntax
 * error here (verified). They exist in TypeScript and via a transpiler.
 * The shape, for when you meet it:
 *
 *   function logged(value, context) {          // context: { kind, name, addInitializer }
 *     if (context.kind !== 'method') return value
 *     return function (...args) {
 *       console.log(`calling ${context.name}`)
 *       return value.apply(this, args)
 *     }
 *   }
 *   class Tape { @logged append(b) {} }
 *
 * The alternative that runs today — a wrapper applied after the class body.
 * Less pretty, no build step, and it is a plain function you can test.
 */
const decorate = (Class, name, wrap) => {
  const original = Class.prototype[name]
  Object.defineProperty(Class.prototype, name, { value: wrap(original, name), writable: true, configurable: true })
  return Class
}
class Recorder {
  append(x) {
    return `appended ${x}`
  }
}
decorate(Recorder, 'append', (fn, methodName) => function (...a) {
  show('11.', `  wrapper saw ${methodName}(${a})`)
  return fn.apply(this, a)
})
show('11.', new Recorder().append('block'))

// ── 12. reflecting over your own code ──────────────────────────────────────

const sample = (a, b = 1, ...rest) => [a, b, rest]
show('12.', `name=${sample.name}`, `length (arity BEFORE the first default)=${sample.length}`)
show('12.', `class detection: ${/^class\s/.test(String(Recorder))}`, `prototype methods: ${Object.getOwnPropertyNames(Recorder.prototype)}`)
show('12.', 'Function.prototype.toString gives you the SOURCE — useful for a hash of a handler, never for parsing semantics')

// ── 13. the traps ──────────────────────────────────────────────────────────

/**
 * TRAP 1 — a Proxy makes every property access a function call. In a hot
 *   path that is a real cost, and it defeats inline caches.
 *
 * TRAP 2 — a Proxy that lies about a frozen property throws at the access
 *   site, far from the code that installed the proxy (see §5).
 *
 * TRAP 3 — Symbols are not privacy. `#private` is; symbols are namespacing.
 *
 * TRAP 4 — FinalizationRegistry as a cleanup mechanism. Timing is
 *   unspecified; use explicit disposal (05 §11).
 *
 * TRAP 5 — `defineProperty` on a shared prototype at runtime deoptimizes
 *   every call site that ever touched it.
 *
 * TRAP 6 — metaprogramming as a substitute for a design. If a table (04)
 *   or a plain wrapper answers the need, it is the better answer: a Proxy
 *   makes the code do something no reader can see by reading it.
 */
show('13.', 'traps documented above')

console.log(out.join('\n'))
export { audited, membrane, perform, redacted, sql, strict }
