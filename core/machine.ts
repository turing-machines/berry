import type { Block, Hash } from './block.ts'
import { Eye } from './eye.ts'
import { Fault, fault } from './fault.ts'
import { binding, code, foldImage, imageAt, input, resolve, visibleTo, type Entry, type Table } from './image.ts'
import type {
  BlobStore,
  Call,
  Defer,
  Peripheral,
  Model,
  Redactor,
  Context,
  ToolDecl,
  Trace,
} from './ports.ts'
import { Runs } from './runs.ts'
import { SYSTOOL_NAMES, systool, type Sys } from './systools.ts'
import { Branch, Tape } from './tape.ts'
import { argsOf, BUDGETS, clip, messages, spoken, stringify, tryParse, type Budgets } from './view.ts'

/**
 * The machine: the reactive law and the calling convention (§6, §10, §14).
 * It knows LINES, never agents — "agent" is a word of the texts it runs,
 * a level above. The one rule: a named head whose fold yields a standing
 * prefix is STEPPED — turns earned by unseen input on its line, silence
 * between turns, the line closed only by an act. Steppedness is DERIVED
 * from the tape at every look, never a register: the tape stays the single
 * source of truth, and the birth of a stepped line is readable ON it — the
 * system cell landing is the birth, the same gesture everywhere. The reset
 * vector is a fixed NAME (wiring configuration, like a CPU's boot
 * address): the machine opens that line at power-on, boot lands whatever
 * the seed holds on it, and the moment the seed's system cell lands the
 * line is steppable — no preinstalled lines, nothing baked in.
 * A reply without calls ends a TURN, never a life. Turns of one line run
 * one at a time, in arrival order; different lines step concurrently. The
 * organs it composes hide their own decisions: the systool gestures and
 * their acks (systools.ts), the process lifecycle (runs.ts), the eye's budgets
 * (eye.ts). Pure orchestration over the ports — no platform APIs.
 *
 * Rust: struct Machine<P: Model, X: Peripheral> { tape, model, … }.
 */

/**
 * The calling convention, stated to every synchronous callee. Not policy —
 * the law of being called: a reply without tool calls ends the call, and
 * its text is what merges back to the caller. It lives here, not on the
 * tape, because it is the prose form of what the loop below mechanically
 * does (§6). Agents get no such protocol: their reply ends a turn, and
 * their line goes on.
 */
const CALL_PROTOCOL = `[machine protocol] You are running as a tool on the machine's tape. A reply
without tool calls ENDS this call, and its text merges back to the caller as
your entire result. If the task needs your tools, call them now — a reply that
only announces a plan delivers that announcement as the result. A fault is a
fault: report it as failure — NEVER invent the result it should have produced.`

/** Actors the port reserves (§7) — never a spawned line's name. */
const RESERVED = new Set(['core', 'port', 'user'])

/**
 * A tools cell declared to a step: the name and the value as written —
 * nothing else. Schemas are content; the core neither validates nor
 * understands them. The driver renders this into whatever dialect its
 * processor speaks, the way a chat template does.
 */
const decl = (name: string, value: unknown): ToolDecl => ({ name, value })

export type MachineDeps = {
  tape: Tape
  model: Model
  peripheral: Peripheral
  /** The scheduler behind every time-shaped debt: re-wakes, re-lands, graces, budgets. */
  defer: Defer
  redact?: Redactor
  trace?: Trace
  budgets?: Partial<Budgets>
  /** The reset vector: the fixed name of the line opened at power-on. */
  root?: string
}

export class Machine {
  readonly tape: Tape
  /**
   * The root line — the line at the reset vector, the one line with no
   * creator. The machine merely opens it; boot lays the seed on it, and
   * the seed's system cell landing is what makes it steppable — WHO wakes
   * to the first word is the tape's content, never the machine's code. In
   * every other way it is a line like any other: same fold, same law,
   * same death.
   */
  readonly root: Branch
  /** The tape's blob store; data blocks reference into it. */
  readonly blobs: BlobStore
  private readonly model: Model
  private readonly peripheral: Peripheral
  private readonly redact: Redactor
  private readonly defer: Defer
  private readonly trace: Trace
  private readonly budgets: Budgets
  /** The organs, each hiding its own decision — wired at birth. */
  private readonly eye: Eye
  private readonly runs: Runs
  private readonly sys: Sys
  /**
   * The root line's eye — where its coverage of its own line stands.
   * Every stepped line has one (tape.sawOf); the root's is the port's
   * usual question.
   */
  get saw(): Hash | undefined {
    return this.tape.sawOf(this.root.name!)
  }
  /**
   * The mailboxes, one per line: turns on one line run one at a time, in
   * arrival order — the core's guarantee about head advancement (§10):
   * serialize, never race; steps are too expensive to retry. Lines step
   * concurrently — one slow line starves no other. Deliveries never
   * queue here — they land at the act; only the wake they schedule does.
   */
  private readonly chains = new Map<string, Promise<unknown>>()
  /** Mailbox entries admitted and not yet finished — the busy truth. */
  private inFlight = 0
  /**
   * Lines whose closing act is queued but not yet on the tape: the act
   * already happened — no further turn may be earned — and the closing
   * ref follows behind the line's own mailbox. Process RAM, like a live
   * run: a crash here loses the close and the line simply lives on,
   * endable again — coherent state, never a zombie.
   */
  private readonly closing = new Set<string>()
  /**
   * The running step's abort handle, per line — the operator's cancel.
   * Process RAM, like a live run: turns of one line serialize, so at most
   * one handle stands per name.
   */
  private readonly stepping = new Map<string, AbortController>()
  /**
   * Branches whose running step said the bare "I am done" gesture — a
   * sys_kill without a name. Step RAM keyed by the Branch object, the
   * identity the eye's focus uses: the loop clears it at entry and reads
   * it after each batch — the gesture ends the TURN (and, on an endable
   * line, the systool already ended the life).
   */
  private readonly gestured = new WeakSet<Branch>()
  /**
   * The re-wakes the machine OWES (§10): a drain that ends with mail
   * still standing — an infrastructure-killed turn, a flaky processor's
   * empty reply over a fresh ask — leaves a debt, and containment
   * without a bound retry source would strand it: the dead hour, where
   * the tape holds the debt and nobody ever knocks. The drain itself
   * arms the line's re-wake as it ends unpaid, doubling while the
   * weather lasts, reset by the first drain that ends clean. Process
   * RAM, like the mailbox chains: a crash loses the timers, and the
   * boot sweep at the door pays the same debt from the tape.
   */
  private readonly rewakes = new Map<string, { cancel: () => void; delay: number }>()
  /**
   * Deliveries the store refused: the reply already lives on its line,
   * but its ROUTING exists nowhere else — so the port re-lands it,
   * backing off while the store's weather lasts, the same owed-retry
   * shape as the re-wakes, the route re-read at every try. Process RAM,
   * and the one stated limit of containment: a crash during store
   * weather loses the routing alone — the content survives on its line,
   * readable by name — never a silent drop while the machine lives.
   */
  private readonly undelivered: Array<{
    target: string
    payload: unknown
    by: string
    from: Hash
  }> = []
  private relanding?: { cancel?: () => void; delay: number }

  constructor(deps: MachineDeps) {
    this.tape = deps.tape
    if (!deps.tape.blobs) throw new Error('the machine needs a tape with a blob store')
    this.blobs = deps.tape.blobs
    this.model = deps.model
    this.peripheral = deps.peripheral
    this.redact = deps.redact ?? ((t) => t)
    this.defer = deps.defer
    this.trace = deps.trace ?? {}
    this.budgets = { ...BUDGETS, ...deps.budgets }

    // The reset vector (§8): open the line at the fixed name, like a CPU
    // fetching from a fixed address at power-on. Opening is not birth —
    // the line is stepped only once a standing prefix lies on it, and
    // laying one is the seed's act (boot), readable on the tape.
    const rootName = deps.root ?? 'berry'
    this.root = new Branch(deps.tape, deps.tape.heads.get(rootName), rootName)

    this.eye = new Eye({
      tape: deps.tape,
      blobs: this.blobs,
      modalities: deps.model.modalities ?? [],
      budgets: this.budgets,
    })
    this.sys = {
      tape: deps.tape,
      blobs: this.blobs,
      peripheral: this.peripheral,
      redact: this.redact,
      budgets: this.budgets,
      root: rootName,
      focus: (branch) => this.eye.focusOf(branch),
      // A gesture that lands a block on a stepped line wakes it — the
      // same entrance every delivery uses; an unstepped name no-ops.
      wake: (line) => void this.wake(line),
      end: (line) => this.end(line),
      stepped: (line) => !this.closing.has(line) && this.stepped(line),
      running: (line) => this.runs.alive(line),
      done: (branch) => this.gestured.add(branch),
      open: (line) => this.mailOf(line, this.tape.heads.get(line)).open,
    }
    this.runs = new Runs({
      tape: deps.tape,
      budgets: this.budgets,
      peripheral: this.peripheral,
      redact: this.redact,
      defer: this.defer,
      route: (site) => this.route(site),
      land: (target, payload, by, from) => this.land(target, payload, by, from),
    })

    // Step provenance (§2): which model acts is machine configuration —
    // recorded on the tape when it changes, never per block. A block's
    // provenance is the nearest config/model cell up its chain; the key is
    // no reader's — the image ignores it, the tape remembers it.
    const cfg = { id: deps.model.id, ...(deps.model.config ?? {}) }
    let prior: unknown
    for (const b of this.tape.chain(this.root.tip)) {
      if (b.type === 'set' && b.payload?.key === 'config/model') {
        prior = b.payload.value
        break
      }
    }
    if (JSON.stringify(prior) !== JSON.stringify(cfg))
      this.root.append('set', { key: 'config/model', value: cfg }, 'core')

    // The eyes normally survive in the register file; without one (a fresh
    // tape, an operator's rewind) a conservative eye derives from the tape
    // itself: the line's newest own words — everything at or before them
    // is answered-for. At least once, never a lost act: an arrival the
    // register would have caught stays past the derived eye and earns its
    // turn; a lost register costs at most one redundant turn. One law, N
    // lines.
    for (const name of this.tape.heads.keys()) {
      if (!this.stepped(name) || this.tape.sawOf(name)) continue
      const site = this.siteOf(name)
      for (const b of this.tape.chain(this.tape.heads.get(name))) {
        if (b.type === 'assistant' && b.by === name) {
          this.tape.setSaw(name, b.hash)
          break
        }
        if (b.hash === site) break
      }
    }
  }

  /**
   * THE one rule of being stepped, derived from the tape at every look —
   * never a register: a named head whose fold yields a standing prefix.
   * A process line and a call line have heads but no prefix — nothing to run
   * a step over; a stepped line lost its head when it closed. SSOT: the
   * same tape mounted anywhere steps the same lines.
   */
  private stepped(name: string): boolean {
    const tip = this.tape.heads.get(name)
    if (!tip) return false
    return foldImage(this.tape, tip, this.siteOf(name)).system.size > 0
  }

  /**
   * A line's birth site — the bound of its fold and window: the call block
   * its birth ref binds its name to. The root (and any line born without a
   * caller) has none: its fold reaches the tape's root.
   */
  private siteOf(name: string): Hash | undefined {
    const at = this.tape.names.get(name)
    return at && this.tape.get(at)?.type === 'call' ? at : undefined
  }

  /** Runs work in a line's mailbox: after everything that line queued so far. */
  private queuedOn<T>(line: string, work: () => Promise<T>): Promise<T> {
    this.inFlight++
    const done = () => {
      this.inFlight--
    }
    const prior = this.chains.get(line) ?? Promise.resolve()
    const p = prior.then(work, work)
    p.then(done, done)
    this.chains.set(
      line,
      p.then(
        () => undefined,
        () => undefined,
      ),
    )
    return p
  }

  /** True while any mailbox work or process is alive — the operator's guard. */
  get busy(): boolean {
    return this.inFlight > 0 || this.runs.pending
  }

  /** Names of processes alive on the peripheral — the operator's guard. */
  get procs(): string[] {
    return this.runs.procs
  }

  /**
   * Lines mid-step right now — the operator's and the witness's
   * quiescence question, read off the cancel handles: a slow provider
   * holds a step for minutes with no block landing, and tape-quiet
   * alone would call a working machine idle.
   */
  get steppingNow(): string[] {
    return [...this.stepping.keys()]
  }

  /**
   * Re-open the runs the register file still holds — work a crash cut
   * short. Agents need no such list: their debt is unseen input past
   * their eye, and the next wake() sweep replays it from the tape.
   */
  resume(): string[] {
    return this.runs.resume()
  }

  /** Quiescence: resolves when no process runs and every mailbox is drained. */
  async settled(): Promise<void> {
    for (;;) {
      await Promise.all([...this.chains.values()])
      if (this.runs.pending) {
        await this.runs.all()
        continue
      }
      if (this.inFlight === 0) {
        await Promise.all([...this.chains.values()])
        if (this.inFlight === 0 && !this.runs.pending) return
      }
    }
  }

  /**
   * THE mail reader — the one walk every mail question derives from
   * (§10): the unseen stretch of a line, from `tip` down to the eye
   * (exclusive) and the birth site (inclusive), answered as every organ
   * asks it. `pending`: unseen input — foreign words or bytes — or an
   * unseen fault result stands, and a turn is earned (a broken button
   * is the machine's problem). `mail`: the oldest unseen exchange — the
   * contiguous run of input just past the eye, oldest-first. `over` and
   * `buried`: what stands above the mail — the line's own words (a
   * reply silence may ratify) and newer input (attention must be
   * pointed). `open`: an ask stands that none of the line's own words
   * cover — the gesture's silence law. The reactive law, the drain, the
   * vector, the gesture and the commit all read THIS; a second walk is
   * how divergence bugs are born. `below` sets an EXCLUSIVE extra floor:
   * the commit reads the stretch strictly ABOVE the turn's own mail —
   * its `mail` is then the next exchange, whose first block's parent is
   * where the eye stops (a fresh read here would merge a mid-turn
   * arrival into the turn's run and cover an ask no one answered — the
   * divergence this one reader exists to kill). The line's own words
   * and the machine's trace (by "core") are output, not input — by
   * authorship, not by deduplication — and the walk is bounded at the
   * birth site: below the fork lies the creator's history, never this
   * line's mail.
   */
  private mailOf(
    name: string,
    tip: Hash | undefined,
    below?: Hash,
  ): { pending: boolean; mail: Block[]; open: boolean; over: boolean; buried: boolean } {
    const site = this.siteOf(name)
    const saw = this.tape.sawOf(name)
    const sawAt = saw ? (this.tape.indexOf(saw) ?? -1) : -1
    const stretch: Block[] = []
    let pending = false
    for (const b of this.tape.chain(tip)) {
      if (b.hash === below) break
      if ((this.tape.indexOf(b.hash) ?? 0) <= sawAt) break
      stretch.push(b)
      if (input(b, name) || (b.type === 'result' && b.payload?.fault === true)) pending = true
      if (b.hash === site) break
    }
    stretch.reverse()
    const m0 = stretch.findIndex((b) => input(b, name))
    let mEnd = m0
    while (m0 >= 0 && mEnd + 1 < stretch.length && input(stretch[mEnd + 1]!, name)) mEnd++
    const mail = m0 >= 0 ? stretch.slice(m0, mEnd + 1) : []
    let over = false
    let buried = false
    for (let i = mEnd + 1; i < stretch.length; i++) {
      const b = stretch[i]!
      if (input(b, name)) buried = true
      else if (b.type === 'assistant' && b.by === name) over = true
    }
    return { pending, mail, open: mail.length > 0 && !over, over, buried }
  }

  /**
   * A wake: catch a stepped line up with its mail — the ONE entrance the
   * outside has (axiom 2: the interrupt), and deliveries use it too.
   * Named, it aims at one line (a name that is not stepped is a no-op —
   * callers need not know); bare, it sweeps every stepped line — the
   * catch-up at the door. Queued like any turn, and a no-op when a line
   * holds nothing unseen — consecutive wakes collapse by construction.
   * Input lands on the tape at the act; waking is merely scheduling the
   * catching-up. The catching-up is a DRAIN: a turn answers one exchange
   * (§10), so standing mail may need several turns — earned here one at
   * a time until the line is caught up or silence defers. Progress is
   * the eye's own movement, so a processor refusing words cannot spin
   * this loop. And THE DRAIN LEAVES NO UNPAID MAIL WITHOUT A WAKE: mail
   * still standing when it ends — a deferring silence, an infra death —
   * arms the line's re-wake, backing off while the weather lasts; a
   * clean drain stands it down. Decided here, in one place, because the
   * act's own wake is CONSUMED by whatever turn it earned: a flaky
   * processor's empty reply over a fresh ask would otherwise leave the
   * mail waiting on a knock nobody owes (the dead-bridge tape: one ask,
   * one empty completion, thirty-eight silent minutes).
   */
  wake(line?: string): Promise<void> {
    // A line with a live process steps nothing — its stepper is the
    // process: unseen input past its eye is written into its stdin, the
    // reactive law with a pipe for a processor.
    for (const n of line ? [line] : this.runs.procs) this.runs.feed(n)
    const names = line ? [line] : [...this.tape.heads.keys()]
    return Promise.all(
      names
        .filter((n) => !this.closing.has(n) && this.stepped(n))
        .map((n) =>
          this.queuedOn(n, async () => {
            while (this.mailOf(n, this.tape.heads.get(n)).pending) {
              const before = this.tape.sawOf(n)
              await this.turnOn(n)
              if (this.tape.sawOf(n) === before) break
            }
            // A closing line owes nothing — its unpaid mail dies with it.
            this.mailOf(n, this.tape.heads.get(n)).pending && !this.closing.has(n)
              ? this.rewake(n)
              : this.calm(n)
          }),
        ),
    ).then(() => undefined)
  }

  /**
   * Cancel the RUNNING step of a line — the operator's hand on the glass.
   * The in-flight completion aborts and the turn dies as the machine's
   * own lawful refusal: the trace lands as a block, the mail is consumed
   * (the operator's word answers it), and the line waits for its next
   * input. A line not stepping is a no-op — the press need not race the
   * turn.
   */
  interrupt(line?: string): void {
    this.stepping.get(line ?? this.root.name!)?.abort()
  }

  /**
   * One turn of a line, on demand — the operator's and the witness's
   * lever. Any line with a head may be forced a turn (a CPU executes from
   * whatever address the operator points it at); only the reactive sweep
   * insists on a standing prefix.
   */
  turn(name?: string): Promise<string> {
    const n = name ?? this.root.name!
    if (n !== this.root.name && !this.tape.heads.has(n))
      throw new Error(`no line named "${n}" — nothing to step`)
    return this.queuedOn(n, () => this.turnOn(n))
  }

  /**
   * One turn of a line, and the turn's delivery: a spawned line's ENDING
   * reply lands on its route's line as a quoting message — the reply
   * lives once, on the line that said it — and the wake schedules the
   * receiver's catching-up. The ending is what the loop RETURNED, never
   * a rescan of the line: mid-work narration is not a reply, and a turn
   * that died delivers nothing — its unpaid mail replays, and the
   * retried turn's ending delivers once (the phantom-delivery tape: a
   * 429-killed turn's "reading the sources now" delivered as the line's
   * word, and the creator nudged a working agent). The root has no site
   * and so no route: its watchers read the tape (§7 — output is
   * reading). A silent turn delivers nothing.
   */
  private async turnOn(name: string): Promise<string> {
    if (this.closing.has(name)) return ''
    if (name !== this.root.name && !this.tape.heads.has(name)) return ''
    const site = this.siteOf(name)
    const before = this.tape.heads.get(name)
    const branch = name === this.root.name ? this.root : new Branch(this.tape, before, name)
    const { said, at } = await this.turnRaw(name, branch, site)
    if (site && at) {
      // The envelope states what the machine knows and the reader cannot
      // see. Between turns a stepped line never works — it WAITS, and
      // "the agent is working on it" is a state this machine cannot be
      // in (the stalled-researcher tape: a worker announced its next
      // steps and ended its turn, and the spawner "waited" for
      // background work no machine runs). Work not listed as running is
      // NOT running — the voice's law, completed for the delivery
      // channel; and the turn's faults ride the same envelope — the job
      // tally's law, completed for turn deliveries. A line its own
      // gesture just closed keeps the bare envelope: the closing ref
      // says done.
      let faults = 0
      for (const b of this.tape.chain(branch.tip)) {
        if (b.hash === before) break
        if (b.type === 'result' && (b.payload as { fault?: unknown })?.fault === true) faults++
      }
      const alive = this.tape.heads.has(name) && !this.closing.has(name)
      const head = alive
        ? `[${name} — ${
            faults ? `${faults} call${faults === 1 ? '' : 's'} faulted this turn; ` : ''
          }the line WAITS: it acts again only when input lands on it]`
        : `[${name}]`
      this.land(this.route(site), { head }, name, at)
    }
    return said
  }

  /**
   * The turn body. The image is refolded every step — a cell laid this
   * turn is callable on the very next step. A spawned agent's fold and
   * window are bounded at its birth site: its law and cells are its own,
   * the creator's wider image stays readable through the tape, never
   * ambient (the same isolation a callee gets).
   *
   * ONE EXCHANGE PER TURN (§10). The turn's MAIL is the oldest unseen
   * exchange — the contiguous run of input blocks just past the eye, read
   * once at the turn's start, so a mid-turn arrival is never this turn's
   * to cover. The eye commits when the turn ENDS, and stops just below
   * the earliest input past the mail, however that input arrived: a later
   * ask already standing and a mid-turn arrival alike each earn their own
   * turn (the wake's drain), in which each is the line's newest mail —
   * the one slot a language processor provably attends. Coverage claimed
   * for more than one exchange is coverage claimed for attention no model
   * gives (the dropped-second-ask tapes). And the interrupt carries its
   * VECTOR: whenever the window alone leaves the turn's charge ambiguous
   * — the mail buried under newer input, or a reply already standing
   * over it — the view states the machine's question at the tail: which
   * mail this turn answers, and which endings are lawful. A protocol is
   * stated at the point of use, never left in standing law alone; the
   * debt and the choice are never guessed from a buried position.
   *
   * SILENCE RATIFIES, NEVER BURIES. A turn that laid no words over fresh
   * mail commits nothing — the mail stays unseen and returns at the next
   * wake, so a processor's empty reply can never bury an ask. The same
   * silence over mail whose answer already stands above it — the line's
   * own words — ratifies the standing reply, and nothing lands: no
   * double answer. A turn only a FAULT ended is still consumed (the
   * machine's own lawful refusal answers the input); a turn
   * infrastructure killed — a provider out of retries, a store refusing —
   * commits nothing, like a turn a crash cut short: the unseen input
   * stays unseen. The machine OWES the wake that retries unpaid mail,
   * and the DRAIN decides it as it ends (wake): mail still standing —
   * whatever turn left it, a deferring silence or a death — arms the
   * line's re-wake, backing off while the weather lasts, reset by the
   * first drain that ends clean; a crash loses the timers and the boot
   * sweep at the door pays the same debt from the tape. Unpaid mail
   * always holds a bound wake — the act that landed it, the armed
   * re-wake, or the door — so a dead hour is unconstructible: the act's
   * wake is consumed by the turn it earns, and the drain re-arms before
   * it lets go. Either way a death is contained — never a thrown
   * escape: wakes are floating promises, and one bad hour of a
   * peripheral must not kill the machine.
   */
  private async turnRaw(
    by: string,
    branch: Branch,
    stop?: Hash,
  ): Promise<{ said: string; at?: Hash }> {
    this.eye.focusOf(branch).clear()
    const table = (at?: Hash) => foldImage(this.tape, at ?? branch.tip, stop).tools
    // The turn's charge, from THE mail reader — the one walk (mailOf).
    const charge = this.mailOf(by, branch.tip)
    const mail = charge.mail
    // The vector is a property of the WAKE, decided once at the turn's
    // start over the standing backlog: a drain turn whose mail sits under
    // later exchanges or under a reply of the line's own gets the
    // machine's question stated. It never flickers in mid-turn — an
    // arrival landing during the turn deserves the tail itself (yours to
    // take), not a machine note displacing it.
    let vector: string | undefined
    if (mail.length && (charge.buried || charge.over))
      vector = `[mail] ${
        charge.over
          ? 'this turn answers the standing mail below. A reply of yours already stands above it: if that reply truly answers this mail, RATIFY it — the bare sys_kill gesture (no name), or an empty reply with no words and no calls; either way nothing lands in the conversation, and the standing reply stays the one answer. Never announce or describe the ratification — words about it ARE the double answer this law forbids. Otherwise do and answer ONLY what is missing.'
          : 'this turn answers the standing mail below — each newer ask earns its own turn.'
      }\n${mail
        .map((b) => clip(spoken(this.tape, b.hash) ?? '', b.hash, this.budgets.block))
        .join('\n')}`
    let seen: Hash | undefined
    let faulted = false
    // The operator's cancel handle for this turn, standing while it runs.
    const ctl = new AbortController()
    if (branch.name) this.stepping.set(branch.name, ctl)
    // STALE means input landed after the current step's view: a
    // turn-ending reply composed for that view no longer answers the
    // newest word, and must not land as if it did.
    const stale = () => {
      for (const b of this.tape.chain(branch.tip)) {
        if (b.hash === seen) break
        if (input(b, by)) return true
      }
      return false
    }
    try {
      return await this.loop(
        branch,
        by,
        this.budgets.turnSteps,
        0,
        (note?: string) => {
          if (branch.tip) seen = branch.tip
          const img = foldImage(this.tape, branch.tip, stop)
          const view = this.eye.sight(
            branch,
            by,
            messages(this.tape, branch.tip, this.budgets, stop, img.view.get('floor'), by),
          )
          // The machine's question rides every view of the turn it was
          // decided for — stated at the point of use, never left in
          // standing law alone (the same move as CALL_PROTOCOL). The
          // budget meter lands last: the freshest line is the gauge.
          if (vector) view.push({ role: 'user', text: vector })
          if (note) view.push({ role: 'user', text: note })
          return {
            system: [...img.system.values()].join('\n\n'),
            tools: Object.entries(img.tools)
              .filter(([, e]) => visibleTo(e.value, 'model'))
              .map(([n, e]) => decl(n, e.value)),
            messages: view,
          }
        },
        table,
        ctl.signal,
        stale,
      )
    } catch (e: any) {
      // A turn that dies leaves its trace: the abort is a block, not a lost
      // return value — the tape is the only output channel there is (§7).
      // A CANCELLED turn died by the operator's word — a lawful refusal
      // like a Fault, never infrastructure: consumed, not retried.
      const cancelled = ctl.signal.aborted
      const message = cancelled
        ? 'step cancelled by the operator'
        : e instanceof Fault
          ? e.message
          : this.redact(String(e?.message ?? e))
      try {
        branch.append('user', `fault: ${message}`, 'core')
      } catch {
        // Even the trace refused (the store itself is down): containment
        // still holds — the eye stays put, the input replays later.
      }
      // Infrastructure death consumes no turn: drop the eye commit. No
      // death delivers: a dead turn has no ending, and the retried one
      // will (one exchange, one delivery).
      if (e instanceof Fault || cancelled) faulted = true
      else seen = undefined
      return { said: `fault: ${message}` }
    } finally {
      if (branch.name && this.stepping.get(branch.name) === ctl)
        this.stepping.delete(branch.name)
      if (branch.name && seen && this.tape.heads.has(branch.name)) {
        // The commit: just below the earliest input past the mail — or the
        // last view's newest block, so input landing after it stays unseen.
        // Answered: the line's own words stand above the mail — this
        // turn's reply or an earlier one silence now ratifies. Both read
        // from THE mail reader (mailOf), the same one the vector and the
        // gesture consulted — the model was told exactly the choice this
        // commit now reads off its behavior.
        const rest = this.mailOf(by, seen, mail[mail.length - 1]?.hash)
        const answered = !mail.length || faulted || this.mailOf(by, branch.tip).over
        const cover = rest.mail[0] ? rest.mail[0].parents[0] : seen
        if (answered && cover) this.tape.setSaw(branch.name, cover)
      }
    }
  }

  /**
   * Arm a line's owed re-wake (§10): the wake fires by itself once the
   * backoff passes — a no-op if input already woke the line sooner, the
   * retry that pays the debt otherwise. Doubling while the weather
   * lasts, capped; a fired timer's entry stays so a second death keeps
   * escalating from where the first left off.
   */
  private rewake(line: string): void {
    const prior = this.rewakes.get(line)
    prior?.cancel()
    const delay = Math.min(prior ? prior.delay * 2 : this.budgets.rewake, this.budgets.rewake * 16)
    this.rewakes.set(line, { cancel: this.defer(delay, () => void this.wake(line)), delay })
  }

  /** The weather cleared for this line: the owed wake stands down. */
  private calm(line: string): void {
    const r = this.rewakes.get(line)
    if (!r) return
    r.cancel()
    this.rewakes.delete(line)
  }

  /**
   * A screen event calls a tool: the periphery's DMA into dispatch — no model
   * step runs. Admitted only for tools whose visibility includes "surface";
   * systools are never surface-callable. The call and its result land on the
   * root line like any other (screen.md §3).
   */
  async invoke(name: string, args: Record<string, unknown>): Promise<string> {
    const table = (at?: Hash) => foldImage(this.tape, at ?? this.root.tip).tools
    // The id is minted inside the mailbox: two events admitted in one
    // breath must not read the same tape length and share one id.
    return this.queuedOn(this.root.name!, () => {
      const call: Call = {
        id: `srf_${this.tape.blocks.length.toString(36)}`,
        tool: name,
        args: JSON.stringify(args ?? {}),
      }
      return this.dispatch(call, this.root, 'port', 0, table, 'surface')
    })
  }

  /**
   * The image loaded at an address: resolve, fold. A data head speaks its
   * decoded bytes through the tape itself, so sys_in(from),
   * sys_ref("text/<name>"), sys_set(at: "text/<name>") makes a script the
   * peripheral holds into a tool — the tape carries the reference, the
   * blob store the text.
   */
  load(addr: string, from?: Hash): { text: string; tools: Record<string, Entry> } {
    const at = resolve(this.tape, addr, this.root.tip)
    if (!at) return { text: '', tools: {} }
    return imageAt(this.tape, at, from ?? at)
  }

  /**
   * Death is an act (§10): from this moment no further turn is earned,
   * and the line closes behind its own mailbox, so a turn in flight
   * finishes and delivers first. The closing ref binds the name to the
   * newest reply (the finished tip when the line never spoke) and the
   * head retires — the same signature every line dies by; a headless
   * name cannot be stepped, so death, like birth, is readable from the
   * tape and the head table alone. The root ends like any line — but by
   * the OPERATOR's hand alone: the gesture refuses it (systools), for
   * the reset vector must keep naming a steppable line while the machine
   * runs — a closed root plus the port's long-lived root Branch would
   * resurrect as a zombie at the next act. The next start's boot lays a
   * successor's seed.
   */
  end(name: string): void {
    // A line with a live process dies by the kill: the exit is a lawful
    // ending — it delivers, signs the closing, and clears the leash.
    if (this.runs.alive(name)) return void this.runs.end(name)
    if (!this.tape.heads.has(name) || this.closing.has(name)) return
    const site = this.siteOf(name)
    this.closing.add(name)
    // A closed line owes nothing: the armed re-wake retires with it, and
    // its escalated backoff must never carry into the name's next
    // incarnation — registers hold position, never identity.
    this.calm(name)
    void this.queuedOn(name, async () => {
      this.closing.delete(name)
      const tip = this.tape.heads.get(name)
      if (!tip) return
      let at: Hash | undefined
      for (const b of this.tape.chain(tip)) {
        if (b.hash === site) break
        if (b.type === 'assistant' && b.by === name) {
          at = b.hash
          break
        }
      }
      try {
        new Branch(this.tape, tip, name).append('ref', { name, at: at ?? tip }, name)
        this.tape.dropHead(name)
      } catch {
        // A refused closing write leaves the head standing — stale state,
        // never lost content; the line still reads by its head.
      }
    })
  }

  /**
   * Where a spawned line's replies land, read from its site at every
   * delivery: "none" is silence; a named line, while it lives; omitted,
   * the line that spawned it. A dead target falls back to the root —
   * never a lost reply. A route must be able to EARN A TURN: a CLOSING
   * line is dead as a route — its act already refused every further turn,
   * so a quote landed there would lie buried in the grave, never read,
   * never rerouted.
   */
  private route(site: Hash): string | null {
    const call = this.tape.get(site)
    // Routing is the spawn's OWN word (at, name, deliver) and only a
    // sys_spawn site carries it: a degraded call's site holds the TOOL's
    // args, where a parameter named "deliver" is the tool's business and
    // must never hijack the delivery — the same shape test resume()
    // derives by.
    const p = call?.payload as { name?: unknown; args?: unknown } | undefined
    const a =
      p?.name === 'sys_spawn'
        ? (tryParse(String(p.args ?? '')) as Record<string, unknown> | string | null)
        : null
    const d = a && typeof a === 'object' ? a.deliver : undefined
    if (d === 'none') return null
    if (typeof d === 'string' && d)
      return this.tape.heads.has(d) && !this.closing.has(d) ? d : this.root.name!
    const by = call?.by
    return by && !this.closing.has(by) && this.stepped(by) ? by : this.root.name!
  }

  /** Land a delivery at the act: merge onto the target line, wake it. */
  private land(target: string | null, payload: unknown, by: string, from: Hash): void {
    if (target === null) return
    const line =
      this.tape.heads.has(target) && !this.closing.has(target) ? target : this.root.name!
    try {
      new Branch(this.tape, this.tape.heads.get(line), line).merge('user', payload, by, from)
    } catch {
      // The store refused the QUOTE — the reply itself is already on its
      // line. The routing is owed: re-land once the weather turns.
      this.undelivered.push({ target, payload, by, from })
      this.reland()
      return
    }
    void this.wake(line)
  }

  /**
   * Arm the owed re-land: one timer drains every refused delivery, each
   * re-entering land() whole — the route re-read, the fallback re-taken.
   * Doubling while the store's weather lasts, capped like the re-wakes;
   * a clean drain resets the backoff.
   */
  private reland(): void {
    if (this.relanding?.cancel) return
    const delay = Math.min(
      this.relanding ? this.relanding.delay * 2 : this.budgets.rewake,
      this.budgets.rewake * 16,
    )
    const cancel = this.defer(delay, () => {
      this.relanding = { delay }
      for (const d of this.undelivered.splice(0)) this.land(d.target, d.payload, d.by, d.from)
      if (!this.undelivered.length) this.relanding = undefined
    })
    this.relanding = { cancel, delay }
  }

  /**
   * The detached call (§6): sys_spawn runs whatever lies at an address.
   * Code is a PROCESS on its own line — settled output lands there,
   * unseen input feeds its stdin, the exit delivers and closes (§10).
   * Prose is an AGENT — a line this machine steps: born equipped (the law
   * and the granted cells land ON the new line, so re-binding upgrades it
   * the way it upgrades any tool), woken by its opening args, alive until
   * sys_kill. Resolution runs against the caller's own table and refs, so
   * spawning amplifies no authority.
   */
  private spawn(
    args: Record<string, unknown>,
    caller: Branch,
    by: string,
    site: Hash,
    t: Table,
  ): string {
    const { tape } = this
    // A systool takes addresses and asks nothing about what lies there: a
    // cell key spawns what its cell attaches, and any durable name or
    // hash spawns the block it names — no cell needed first.
    const given = String(args.at ?? '')
    const entry = t[given]
    const addr = String(entry?.at ?? given)
    const at = resolve(tape, addr, caller.tip)
    if (!at)
      fault(`nothing at "${given}" to spawn — pass a cell key, a durable name, or a block hash`)
    // The seal: a table entry anchors at its declaring cell; a bare name
    // anchors at the ref block that bound it — either binding is the birth
    // certificate the equipment folds back from. Bounded by the site: a
    // ref a concurrent line lands a moment later must not become this
    // birth's certificate.
    const seal = entry?.from ?? binding(tape, addr, site)
    const img = imageAt(tape, at, seal ?? at)
    if (!img.text) fault(`the text at "${given}" is empty — nothing to run`)
    const script = code(img.text)
    // Naming reads the caller's INTENT, never faults on a taken name:
    // models reuse memorable names, and a refusal whose recovery is
    // mechanical (add a suffix) is a refusal the machine absorbs. Only a
    // LIVING line's name is untouchable — a head moves by its line's own
    // steps alone — and is qualified with the site, always fresh. The
    // durable name of a CLOSED line re-binds by the birth ref: re-binding
    // upgrades, the same law every ref lives by — a respawn under its own
    // name IS that name's next incarnation, not a stranger with a suffix.
    const asked =
      typeof args.name === 'string' && args.name ? args.name : `${given}@${site.slice(0, 12)}`
    const name =
      tape.heads.has(asked) || RESERVED.has(asked) ? `${asked}@${site.slice(0, 12)}` : asked
    const deliver =
      args.deliver == null
        ? undefined
        : args.deliver === 'none'
          ? 'none'
          : tape.heads.has(String(args.deliver))
            ? String(args.deliver)
            : fault(
                `deliver must be "none" or a living line's name — no line is named "${args.deliver}"; omit it to deliver here`,
              )
    // THE mail reader for args (argsOf): an object opens as named args, a
    // bare string IS the opening words, an array is positional — the shape
    // models reach for first ("args": "the task itself") once silently
    // dropped to {} and the born agent woke to an empty ask.
    const opening = argsOf(args.args)
    const routed =
      deliver === 'none'
        ? 'it delivers nowhere — read it by name when you need it'
        : deliver
          ? `each reply lands on "${deliver}" as a message`
          : 'each reply arrives here as a message that wakes this line'

    if (script) {
      this.runs.admit()
      this.runs.launch({ name, given, script, args: opening, caller, site, by })
      return `spawned "${name}" — a process on the peripheral, on its own line; sys_read("${name}") watches it; sys_out(at, to: "${name}") writes into its stdin; ${
        deliver === 'none'
          ? 'it delivers nowhere — read it by name when you need it'
          : deliver
            ? `each settled answer and its exit land on "${deliver}"`
            : 'each settled answer and its exit arrive here as messages that wake this line'
      }; the exit closes the line`
    }

    const steppedNow = [...tape.heads.keys()].filter((n) => this.stepped(n)).length
    if (steppedNow >= this.budgets.lines)
      fault(
        `the machine already steps ${steppedNow} lines — sys_kill one, or serve the need from a living line`,
      )
    // The birth, all of it tape content: the birth ref, then the
    // genesis-pattern equipment — the law and the granted cells land ON
    // the new line as cells carrying ADDRESSES, so re-binding a name
    // upgrades the agent the way it upgrades any tool. The system cell
    // merges its resolution as the set-time pin — and the system cell IS
    // what makes the line stepped: the same gesture that births the root.
    const line = new Branch(tape, site, name)
    caller.append('ref', { name, at: site }, by)
    line.merge('set', { key: `system/${name}`, at: addr }, by, at)
    for (const [tn, e] of Object.entries(img.tools)) {
      if (e.value == null && e.at == null) continue // a bare pair would read as a clearing
      const cell: Record<string, unknown> = { key: `tools/${tn}`, value: e.value ?? null }
      if (e.at != null) cell.at = e.at
      line.append('set', cell, by)
    }
    // The opening message is the first INPUT: it earns the first turn —
    // spawn runs the agent now, and waiting is what comes after.
    line.append('user', stringify(opening), by)
    void this.wake(name)
    const manifest = Object.keys(img.tools).length
      ? ` with tools: ${Object.keys(img.tools).join(', ')}`
      : ' with no tools — only itself'
    return `spawned agent "${name}"${manifest} — a line this machine steps: any block landing on it wakes it (a reply, sys_out(at, to: "${name}"), a spawn delivering there); ${routed}; it lives until sys_kill("${name}") — or its own bare sys_kill`
  }

  /**
   * The step loop shared by turns and called tools; only the view differs.
   * It returns the ENDING: the reply text and — when words of the owner's
   * landed this loop — the newest such block's hash. A delivery can only
   * ever quote what an ending returned, so mid-work narration and a dead
   * turn's last words are undeliverable by construction.
   */
  private async loop(
    branch: Branch,
    owner: string,
    steps: number,
    depth: number,
    view: (note?: string) => Context,
    table: (at?: Hash) => Table,
    signal?: AbortSignal,
    stale?: () => boolean,
  ): Promise<{ said: string; at?: Hash }> {
    let reply: Block | undefined
    this.gestured.delete(branch)
    for (let i = 0; i < steps; i++) {
      // THE METER: a ceiling the machine will enforce is stated while it
      // still matters — the last quarter of the turn's steps counts down
      // at the view's tail, so the model wraps up or spawns long work
      // instead of dying blind at the wall (the budget-fault tapes: eight
      // runs killed mid-work with no warning). Enforcement without
      // visibility is a trap; the gauge rides the dashboard.
      const left = steps - i
      const note =
        left <= Math.max(2, steps >> 2)
          ? `[budget] ${left} of ${steps} steps remain in this turn — finish now: land what stands, move long work to its own line (sys_spawn), and reply. A fresh turn continues from whatever remains on the line.`
          : undefined
      const ctx = view(note)
      this.trace.step?.(i + 1, ctx)
      const { text, calls } = await this.model.complete(ctx, signal)

      // FRESHNESS AT LANDING (§10): a turn-ending reply composed while new
      // input was landing answers a window that no longer ends the
      // conversation — to the reader it is the machine answering
      // yesterday's word. It lands nowhere; the step reruns over the
      // refolded view, and one fresh reply answers everything standing.
      // Mid-work narration still lands — only the ENDING must be current.
      if (!calls.length && stale?.()) continue

      // What lands is what returns: the trimmed text is the block AND the
      // reply, one value.
      const said = text.trim()
      if (said) reply = branch.append('assistant', said, owner)
      if (!calls.length) return { said: said || '(empty)', at: reply?.hash }

      // Systools are ordered acts on the machine: they run before the batch
      // fans out, in emission order among themselves (§6). A systool is a
      // systool only while no edge shadows its cell — the same rule dispatch
      // decides by. Tool calls then fan out: each branches, runs
      // concurrently, and merges back as it completes.
      const t = table(branch.tip)
      const isSystool = (c: Call) => SYSTOOL_NAMES.has(c.tool) && !t[c.tool]?.at
      for (const c of calls) {
        if (isSystool(c)) await this.dispatch(c, branch, owner, depth, table, 'model', signal)
      }
      await Promise.all(
        calls
          .filter((c) => !isSystool(c))
          .map((c) => this.dispatch(c, branch, owner, depth, table, 'model', signal)),
      )

      // The bare gesture said "I am done" (systools set the mark): the
      // step's batch ran whole, and the loop ends here — the newest
      // reply already laid is the ending word. No completion follows a
      // farewell, so a dying line never steps into the weather.
      if (this.gestured.has(branch))
        return { said: reply ? String(reply.payload) : '(empty)', at: reply?.hash }
    }
    // The fault names the concept AND the mending act (§10): a bare
    // "exceeded" leaves the next turn re-deriving the world with ps and
    // ls (the re-orientation tapes); the work is unfinished, not wrong.
    return fault(
      `step budget exceeded — ${steps} steps ran, and everything they did stands on the line; a fresh turn continues from there. Work that takes minutes belongs on a spawned line (sys_spawn): it runs while you answer.`,
    )
  }

  /**
   * The calling convention: the call site lands on the caller's line, the
   * callee steps on a branch forked there, and the result merges back — a
   * block whose first parent is the caller's line, second the callee's tip.
   */
  private async dispatch(
    call: Call,
    caller: Branch,
    by: string,
    depth: number,
    table: (at?: Hash) => Table,
    origin: 'model' | 'surface' = 'model',
    signal?: AbortSignal,
  ): Promise<string> {
    const args = (tryParse(call.args || '{}') ?? {}) as Record<string, unknown>
    const site = caller.append('call', { id: call.id, name: call.tool, args: call.args }, by)
    this.trace.call?.(depth, call.tool, args)

    let out = ''
    let isFault = false
    let detached = false
    let callee: Branch | undefined

    try {
      const t = table(site.hash)
      const entry = t[call.tool]
      if (!entry)
        fault(
          `no tool named "${call.tool}". Callable here: ${Object.keys(t).join(', ') || '(none)'}`,
        )
      if (!visibleTo(entry.value, origin))
        fault(
          origin === 'model'
            ? `tool "${call.tool}" answers screen events only — its visibility does not include "model"`
            : `tool "${call.tool}" is not surface-callable — a screen event may call only tools whose visibility includes "surface"`,
        )
      // The entry point is an address, resolved at the very call: a NAME
      // follows its ref — re-binding upgrades the tool — a HASH pins. A
      // cell with no address: the key itself is one — a machine operation
      // first, else a durable name.
      const addr =
        entry.at != null ? String(entry.at) : SYSTOOL_NAMES.has(call.tool) ? undefined : call.tool
      const at = addr === undefined ? undefined : resolve(this.tape, addr, caller.tip)
      if (entry.at != null && !at)
        fault(
          `the entry point of "${call.tool}" — "${entry.at}" — resolves to nothing; re-bind the name or re-set the cell`,
        )
      if (!at) {
        if (!SYSTOOL_NAMES.has(call.tool))
          fault(
            `"${call.tool}" has no entry point and names nothing durable — attach one with "at", or bind the name with sys_ref`,
          )
        // The machine's own gestures answer only a model's step — never the
        // periphery, whatever visibility a cell claims. The gate lives where
        // systool-ness is decided, so no cell value can reopen it.
        if (origin !== 'model')
          fault(`"${call.tool}" is a systool — the machine's own gestures are never surface-callable`)
        out =
          call.tool === 'sys_spawn'
            ? this.spawn(args, caller, by, site.hash, t)
            : await systool(this.sys, call.tool, args, caller, by)
      } else if (depth >= this.budgets.depth) {
        fault('call nesting too deep')
      } else {
        const img = this.load(at, entry.from)
        if (!img.text)
          fault(`the text of "${call.tool}" is empty — nothing at ${at} to run`)
        const script = code(img.text)
        if (script) {
          // The text names the peripheral: the process opens on a line
          // forked at the site — the same fork every callee gets — and its
          // settled output lands there as blocks (redacted at the
          // boundary). Within the sync budget the exit resolves here and
          // the result quotes the line; past it the run DEGRADES to a
          // named, leashed line and lives on — a slow process is watched,
          // never shot.
          callee = caller.fork(site.hash)
          const r = await this.runs.call({
            tool: call.tool,
            script,
            args,
            branch: callee,
            caller,
            site: site.hash,
            by,
            signal,
          })
          if (r.degraded) {
            detached = true
            out = `still running as "${r.degraded}" — the ${Math.round(
              this.budgets.sync / 1000,
            )}s sync budget passed; its output lands on its line (sys_read("${r.degraded}") watches it), sys_out(at, to: "${r.degraded}") writes into its stdin, and its exit will deliver here as a message`
          } else if (r.died) {
            // The fault names the call's WORLD, not only the corpse: which
            // text ran (the stale-binding class — a disk fix proven via
            // bash while the table ran the old tape text, three identical
            // usage-faults deep) and how the args arrived (the convention-
            // mismatch class — a parser written for a dialect the machine
            // does not speak). Both misdiagnoses die at the first fault.
            const world = `\nran "${String(entry.at ?? call.tool)}" → ${at}${
              r.how ? `; ${this.redact(r.how)}` : ''
            }`
            fault(
              r.out
                ? `${r.reason}\n${r.out.slice(-2_000)}${world}`
                : `${r.reason} — the process produced no output at all${world}`,
            )
          } else {
            out = r.out || '(no output)'
          }
        } else {
          callee = caller.fork(site.hash)
          out = await this.runPrompt(call.tool, entry, img, args, callee, site.hash, by, depth, signal)
        }
      }
    } catch (e: any) {
      isFault = true
      out = `fault: ${e instanceof Fault ? e.message : this.redact(String(e?.message ?? e))}`
      // A callee that died mid-flight did not die in vain: its branch is on
      // the tape, and the fault says where — or the work would be findable
      // only by someone who already knows the merge topology.
      if (callee?.tip)
        out += ` — the callee's work so far survives on its branch: sys_read("${callee.tip}", {depth: 30}) walks it newest-first`
    }

    // A merged reply lives once — on the callee's line; the result block
    // quotes it through its second parent (the view's quote rule). The
    // copy is omitted ONLY when the tip provably speaks it — an empty
    // final reply leaves the tip at the seed, and quoting that would echo
    // the args as the answer; a multi-chunk stream differs from its tip
    // and stays inline whole. Inline output is for words that exist
    // nowhere else: systool returns, faults, the unsaid. A DEGRADED call
    // appends without merging: a merged result is the synchronous return
    // that ends a screen, and this line still runs — its own closing
    // signature ends it.
    const payload: Record<string, unknown> = { id: call.id, name: call.tool }
    if (isFault || detached || !callee?.tip || spoken(this.tape, callee.tip) !== out)
      payload.output = out
    if (isFault) payload.fault = true
    !detached && callee?.tip
      ? caller.merge('result', payload, by, callee.tip)
      : caller.append('result', payload, by)
    this.trace.result?.(depth, out)
    return out
  }

  /** Prose steps on the language processor, on its own branch. */
  private async runPrompt(
    name: string,
    entry: Entry,
    img: { text: string; tools: Record<string, Entry> },
    args: Record<string, unknown>,
    callee: Branch,
    site: Hash,
    by: string,
    depth: number,
    signal?: AbortSignal,
  ): Promise<string> {
    // The args block seeding the branch — laid once, at birth.
    if (callee.tip === site) callee.append('user', stringify(args), by)

    // The callee's table — the LDT switch (§6): its own image's cells, plus
    // whatever cells it lays on its own branch. Its own name is a given —
    // recursion is the one edge content addressing cannot draw, so the
    // machine provides the fixpoint. The caller's wider image stays readable
    // through the tape, never callable.
    const fold = (at?: Hash) =>
      foldImage(this.tape, at ?? callee.tip, site, {
        system: new Map(),
        tools: { [name]: entry, ...img.tools },
        view: new Map(),
      })
    const table = (at?: Hash) => fold(at).tools

    const { said } = await this.loop(
      callee,
      name,
      this.budgets.toolSteps,
      depth + 1,
      (note?: string) => {
        const fimg = fold(callee.tip)
        const view = this.eye.sight(
          callee,
          name,
          messages(this.tape, callee.tip, this.budgets, site, fimg.view.get('floor'), name),
        )
        if (note) view.push({ role: 'user', text: note })
        return {
          system: `${img.text}\n\n${CALL_PROTOCOL}`,
          tools: Object.entries(fimg.tools)
            .filter(([, e]) => visibleTo(e.value, 'model'))
            .map(([n, e]) => decl(n, e.value)),
          // Isolated view: the walk stops at the call site, so the callee sees
          // args and its own steps — not the caller's context. A policy, not
          // architecture (§6 of the concept). Its own floor grounds it too.
          messages: view,
        }
      },
      table,
      signal,
    )
    return said
  }
}
