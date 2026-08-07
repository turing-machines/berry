/**
 * ═══════════════════════════════════════════════════════════════════════
 *  01 — OBJECT-ORIENTED NOTATION: every construct, in one file
 * ═══════════════════════════════════════════════════════════════════════
 *
 *  1  class, constructor, fields, methods
 *  2  private (#) fields, methods, static private, brand checks
 *  3  accessors: get / set, and when they lie
 *  4  static: fields, methods, static blocks, `this` in static
 *  5  inheritance: extends, super, overriding, abstract-by-refusal
 *  6  composition over inheritance (the default answer)
 *  7  mixins — multiple inheritance without the diamond
 *  8  well-known symbols: iterator, toPrimitive, toStringTag, hasInstance
 *  9  the classic patterns: factory, builder, singleton, observer,
 *     strategy, decorator, adapter, null object
 * 10  errors: subclassing, cause, AggregateError, Error.isError
 * 11  equality, cloning, freezing, and value objects
 * 12  the traps: `this` loss, prototype mutation, instanceof across realms
 *
 *  Run: node paradigms/notation/reference/01-oop.js
 */

const out = []
const show = (section, ...vals) => out.push(`${section} ${vals.map((v) => (typeof v === 'string' ? v : JSON.stringify(v))).join(' ')}`)

// ── 1. class, constructor, fields, methods ─────────────────────────────────

class Block {
  // A public class field: initialized per instance, before the constructor body.
  type = 'block'
  parents = []

  constructor(payload, by) {
    this.payload = payload
    this.by = by
  }

  // A prototype method: ONE function shared by every instance.
  describe() {
    return `${this.type} by ${this.by}`
  }

  // An arrow class field binds `this` per instance — costs one closure each,
  // buys immunity to `this` loss (see section 12).
  describeBound = () => this.describe()
}

show('1.', new Block('hello', 'user').describe())

// ── 2. private fields, private methods, static private, brand checks ───────

class Tape {
  // TRULY private: not reachable by reflection, Proxy, or JSON. The only
  // hard encapsulation JavaScript has.
  #blocks = []
  static #instances = 0

  constructor() {
    Tape.#instances++
  }

  #validate(block) {
    if (!block?.type) throw new TypeError('a block needs a type')
    return block
  }

  append(block) {
    this.#blocks.push(Object.freeze(this.#validate(block)))
    return this
  }

  /** Readonly to every holder — the owner mutates through its own field. */
  get blocks() {
    return this.#blocks
  }

  /**
   * THE BRAND CHECK: `#field in obj` is the only reliable "is this really
   * one of mine" test. instanceof lies across realms and can be forged via
   * Symbol.hasInstance; a private field cannot.
   */
  static isTape(v) {
    return #blocks in Object(v)
  }

  static get created() {
    return Tape.#instances
  }
}

const tape = new Tape().append({ type: 'user', payload: 'hi' })
show('2.', `blocks=${tape.blocks.length}`, `isTape(tape)=${Tape.isTape(tape)}`, `isTape({})=${Tape.isTape({})}`)

// ── 3. accessors ───────────────────────────────────────────────────────────

class Budget {
  #spent = 0
  #limit

  constructor(limit) {
    this.#limit = limit
  }

  get remaining() {
    return this.#limit - this.#spent
  }

  /**
   * A setter that VALIDATES is good. A setter that does I/O, or that costs
   * more than a field read, is a method wearing a property's clothes — and
   * every caller will assume it is free. That is the accessor trap.
   */
  set limit(v) {
    if (typeof v !== 'number' || v < this.#spent) throw new RangeError(`limit below what is already spent (${this.#spent})`)
    this.#limit = v
  }

  spend(n) {
    if (n > this.remaining) throw new RangeError(`over budget by ${n - this.remaining}`)
    this.#spent += n
    return this.remaining
  }
}

const budget = new Budget(100)
budget.spend(30)
show('3.', `remaining=${budget.remaining}`)

// ── 4. static fields, methods, and static initialization blocks ────────────

class Registry {
  static #entries = new Map()
  static defaults

  // A static block: runs once, at class definition, with `this` = the class.
  // The place for computed static state that needs statements, not one
  // expression — and it can reach the class's own private statics.
  static {
    this.defaults = Object.freeze({ retries: 3, timeout: 5_000 })
    for (const [k, v] of Object.entries({ bash: 'shell', recall: 'search' })) this.#entries.set(k, v)
  }

  static register(name, kind) {
    this.#entries.set(name, kind)
    return this
  }

  static get names() {
    return [...this.#entries.keys()]
  }
}

show('4.', `names=${Registry.names.join(',')}`, `defaults.retries=${Registry.defaults.retries}`)

// ── 5. inheritance ─────────────────────────────────────────────────────────

class Line {
  constructor(name) {
    if (new.target === Line) throw new TypeError('Line is abstract — construct a subclass')
    this.name = name
  }

  // "Abstract" by refusal: JS has no abstract keyword, so the base states
  // the contract by throwing. Loud beats silently-returns-undefined.
  step() {
    throw new Error(`${this.constructor.name} must implement step()`)
  }

  toString() {
    return `${this.constructor.name}(${this.name})`
  }
}

class AgentLine extends Line {
  #turns = 0

  constructor(name, law) {
    super(name) // must come before any `this`
    this.law = law
  }

  step() {
    return `${super.toString()} turn ${++this.#turns}`
  }
}

show('5.', new AgentLine('helper', 'be brief').step())
try {
  new Line('x')
} catch (e) {
  show('5.', `abstract refused: ${e.message}`)
}

// ── 6. composition over inheritance ────────────────────────────────────────

/**
 * The default answer. Inheritance couples you to a base class's ENTIRE
 * surface forever; composition couples you to the one thing you asked for.
 * Reach for `extends` only when the subtype genuinely IS the supertype
 * everywhere the supertype is accepted (Liskov), which is rarer than it
 * feels while typing.
 */
const withMailbox = () => {
  const queue = []
  return { post: (m) => queue.push(m), take: () => queue.shift(), get pending() { return queue.length } }
}

class ComposedLine {
  constructor(name) {
    this.name = name
    this.mail = withMailbox() // HAS-A, not IS-A
  }
  step() {
    const m = this.mail.take()
    return m ? `${this.name} answered "${m}"` : `${this.name} waits`
  }
}

const composed = new ComposedLine('bridge')
composed.mail.post('hello?')
show('6.', composed.step(), '|', composed.step())

// ── 7. mixins ──────────────────────────────────────────────────────────────

/**
 * A mixin is a class FACTORY: it takes a base and returns a subclass. This
 * is how JS gets multiple inheritance without a diamond — the chain stays
 * linear, and `super` works normally inside each mixin.
 */
const Serializable = (Base) =>
  class extends Base {
    toJSON() {
      return { kind: this.constructor.name, ...this }
    }
  }

const Comparable = (Base) =>
  class extends Base {
    equals(other) {
      return JSON.stringify(this) === JSON.stringify(other)
    }
  }

class Cell {
  constructor(key, value) {
    this.key = key
    this.value = value
  }
}

class RichCell extends Serializable(Comparable(Cell)) {}

const rc = new RichCell('tools/bash', { params: {} })
show('7.', JSON.stringify(rc), `equals-self=${rc.equals(new RichCell('tools/bash', { params: {} }))}`)

// ── 8. well-known symbols: making your object behave like a builtin ────────

class Trajectory {
  #blocks
  constructor(blocks) {
    this.#blocks = blocks
  }

  /** for...of, spread, destructuring — all of it, from one method. */
  *[Symbol.iterator]() {
    for (let i = this.#blocks.length - 1; i >= 0; i--) yield this.#blocks[i]
  }

  /** `${x}` and +x go through here. 'default' is what == and + use. */
  [Symbol.toPrimitive](hint) {
    return hint === 'number' ? this.#blocks.length : `Trajectory(${this.#blocks.length})`
  }

  /** Object.prototype.toString.call(x) — shows up in console and in logs. */
  get [Symbol.toStringTag]() {
    return 'Trajectory'
  }

  /** Custom instanceof. Powerful, and exactly why instanceof cannot be trusted. */
  static [Symbol.hasInstance](v) {
    return Array.isArray(v?.blocks)
  }
}

const traj = new Trajectory(['a', 'b', 'c'])
show('8.', [...traj], `as number: ${+traj}`, `as string: ${`${traj}`}`, Object.prototype.toString.call(traj))
show('8.', `forged instanceof: ${{ blocks: [] } instanceof Trajectory}`)

// ── 9. the classic patterns, each in its smallest honest form ──────────────

// FACTORY — a function that decides which class you get.
const makeLine = (kind, name) => (kind === 'agent' ? new AgentLine(name, 'law') : new ComposedLine(name))

// BUILDER — for objects with many optional parts; returns `this` to chain.
class SpawnBuilder {
  #spec = { tools: [] }
  at(addr) {
    this.#spec.at = addr
    return this
  }
  named(n) {
    this.#spec.name = n
    return this
  }
  granting(...tools) {
    this.#spec.tools.push(...tools)
    return this
  }
  build() {
    if (!this.#spec.at) throw new Error('a spawn needs an address')
    return Object.freeze({ ...this.#spec })
  }
}

// SINGLETON — in ESM, a module-level const IS a singleton. A class with
// getInstance() is a singleton plus ceremony; prefer the module.
export const theClock = Object.freeze({ now: () => 0 })

// OBSERVER — the one pattern that survives contact with reality.
class Subject {
  #watchers = new Set()
  watch(fn) {
    this.#watchers.add(fn)
    return () => this.#watchers.delete(fn) // the unsubscribe IS the return value
  }
  emit(event) {
    for (const w of this.#watchers) w(event)
  }
}

// STRATEGY — a behaviour passed in, not subclassed in.
class Composer {
  constructor(render) {
    this.render = render
  }
  compose(blocks) {
    return blocks.map(this.render).join('\n')
  }
}

// DECORATOR — wrap, keep the interface, add one thing.
// TRAP, worth its own line: `Object.assign` copies the VALUE an accessor
// currently returns, not the accessor. Written with assign, `calls` would
// freeze at 0 forever and read like a broken counter. Accessors are copied
// only by defineProperty / getOwnPropertyDescriptors.
const counting = (obj, method) => {
  let n = 0
  const original = obj[method].bind(obj)
  const wrapper = Object.create(obj)
  wrapper[method] = (...a) => (n++, original(...a))
  Object.defineProperty(wrapper, 'calls', { get: () => n, enumerable: true })
  return wrapper
}

// ADAPTER — make a foreign shape speak your port's language.
const adaptLegacy = (legacy) => ({ load: (from) => Promise.resolve(legacy.readSync(from)) })

// NULL OBJECT — the shape that does nothing, so callers need no branch.
const NoPeripheral = Object.freeze({ load: async () => ({ data: '' }), store: async () => 0 })

const subject = new Subject()
const unwatch = subject.watch((e) => show('9.', `observed: ${e}`))
subject.emit('first')
unwatch()
subject.emit('second (nobody hears this)')
show('9.', JSON.stringify(new SpawnBuilder().at('text/bridge').named('bridge').granting('bash').build()))
const counted = counting(new Composer((b) => `- ${b}`), 'compose')
counted.compose(['a'])
counted.compose(['b'])
show('9.', `decorated calls=${counted.calls}`, `factory: ${makeLine('agent', 'z').constructor.name}`)
show('9.', `null object: ${JSON.stringify(await NoPeripheral.load())}`, `adapter: ${await adaptLegacy({ readSync: () => 'bytes' }).load('x')}`)

// ── 10. errors ─────────────────────────────────────────────────────────────

/**
 * A custom error class is worth it when a CALLER will branch on it. If
 * nobody catches it specifically, a plain Error with a good message is
 * better — a class nobody catches is a taxonomy nobody reads.
 */
class FaultError extends Error {
  name = 'FaultError'
  constructor(concept, { mend, world, cause } = {}) {
    // The message carries the whole teaching; `cause` carries the chain.
    super(`${concept}${world ? ` — ${world}` : ''}${mend ? `. ${mend}` : ''}`, { cause })
    this.concept = concept
    this.mend = mend
  }
}

try {
  try {
    throw new TypeError('blob missing')
  } catch (cause) {
    throw new FaultError('nothing to read at "text/x"', { world: 'known: text/a, text/b', mend: 'sys_in the file first', cause })
  }
} catch (e) {
  show('10.', e.message)
  show('10.', `cause=${e.cause.message}`, `isError=${Error.isError(e)}`, `instanceof=${e instanceof FaultError}`)
}

const agg = new AggregateError([new Error('one'), new Error('two')], 'both adapters failed')
show('10.', `${agg.message}: ${agg.errors.map((e) => e.message).join(', ')}`)

// ── 11. equality, cloning, freezing, value objects ────────────────────────

/**
 * JS has no value types. An object with identity semantics that you WANT
 * compared by value must say so itself: freeze it, and give it an equals.
 */
class Hash {
  constructor(hex) {
    this.hex = hex
    Object.freeze(this)
  }
  equals(other) {
    return other instanceof Hash && other.hex === this.hex
  }
  static from(hex) {
    return new Hash(hex)
  }
}

const h1 = Hash.from('abc')
const h2 = Hash.from('abc')
show('11.', `h1===h2: ${h1 === h2}`, `h1.equals(h2): ${h1.equals(h2)}`)

// structuredClone deep-copies data — but DROPS methods and class identity.
const cloned = structuredClone({ nested: { n: 1 }, when: new Date(0), set: new Set([1]) })
show('11.', `structuredClone keeps Date/Set: ${cloned.when instanceof Date} ${cloned.set instanceof Set}`)
const clonedInstance = structuredClone({ ...h1 })
show('11.', `...but a class instance comes back plain: ${clonedInstance instanceof Hash}`)

// Object.freeze is SHALLOW. Deep freezing is a function you write once.
const deepFreeze = (o) => (Object.values(o).forEach((v) => v && typeof v === 'object' && deepFreeze(v)), Object.freeze(o))
const frozen = deepFreeze({ a: { b: 1 } })
try {
  frozen.a.b = 2
} catch (e) {
  show('11.', `deep freeze holds in strict mode: ${e.constructor.name}`)
}

// ── 12. the traps ──────────────────────────────────────────────────────────

// TRAP 1 — `this` loss. A prototype method passed as a callback forgets its
// receiver. Three cures: .bind, an arrow field, or a wrapper lambda.
const loose = new Block('x', 'y').describe
try {
  loose()
} catch (e) {
  show('12.', `this-loss: ${e.constructor.name}`)
}
show('12.', `cured by arrow field: ${new Block('x', 'y').describeBound()}`)

// TRAP 2 — instanceof across realms (a worker, a vm, an iframe) is false
// even for the "same" class. Brand checks (#field in obj) or a
// Symbol.for() tag survive realm boundaries; instanceof does not.
const REALM_TAG = Symbol.for('berry.block')
class TaggedBlock {
  [REALM_TAG] = true
  static is(v) {
    return Boolean(v?.[REALM_TAG])
  }
}
show('12.', `cross-realm-safe check: ${TaggedBlock.is(new TaggedBlock())}`)

// TRAP 3 — prototype mutation at runtime deoptimizes and surprises. Say the
// shape in the constructor or as fields; never grow it later.

// TRAP 4 — getters that hide cost, setters that do I/O. See section 3.

// TRAP 5 — deep inheritance chains. Two levels is a design; four is a bug
// report waiting to be filed. Mixins (7) or composition (6) instead.

console.log(out.join('\n'))
export { Block, Budget, Cell, FaultError, Hash, Line, Registry, Subject, Tape, Trajectory }
