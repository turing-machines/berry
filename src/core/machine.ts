import type { Hash } from './block.ts'
import { Eye } from './eye.ts'
import { Fault, fault } from './fault.ts'
import { code, foldImage, imageAt, input, resolve, visibleTo, type Entry, type Table } from './image.ts'
import type {
  BlobStore,
  Call,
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
import { BUDGETS, messages, spoken, stringify, tryParse, type Budgets } from './view.ts'

/**
 * The machine: the mailbox, the reactive law, and the calling convention —
 * turns and job deliveries on the machine's line run one at a time, in
 * arrival order, and a call branches, steps, and merges back (§6, §10,
 * §14). The organs it composes hide their own decisions: the systool
 * gestures and their acks (systools.ts), the run lifecycle (runs.ts), the
 * eye's budgets (eye.ts). Pure orchestration over the ports — no platform
 * APIs.
 *
 * Rust: struct Machine<P: Model, X: Peripheral> { tape, model, … }.
 */

/**
 * The calling convention, stated to every callee. Not policy — the law of
 * being called: a reply without tool calls ends the call, and its text is
 * what merges back to the caller. It lives here, not on the tape, because it
 * is the prose form of what the loop below mechanically does (§6).
 */
const CALL_PROTOCOL = `[machine protocol] You are running as a tool on the machine's tape. A reply
without tool calls ENDS this call, and its text merges back to the caller as
your entire result. If the job needs your tools, call them now — a reply that
only announces a plan delivers that announcement as the result. A fault is a
fault: report it as failure — NEVER invent the result it should have produced.`

/**
 * The grace: a detached run that worked and then fell silent is challenged
 * ONCE before its silence delivers. Models narrate plans between calls, and
 * a convention that reads narration as the final answer is strictness
 * against the producer's prior — the author's respawn debt. The challenge
 * is a protocol block by "core" on the run's own line: the machine's own
 * prose, never outside input — it cuts no span and earns no turn. Budgeted
 * (BUDGETS.graces), never a mode. Three exits, each a SHAPE: an empty
 * reply confirms — the challenged reply stands and delivers at no cost (an
 * identical restatement is the same confirmation, and appends no second
 * block); other words replace it; calls continue the work.
 */
const GRACE = `[machine protocol] That reply made no tool calls. If the work is COMPLETE,
reply with NOTHING: an empty reply delivers the reply above as your entire
result, exactly as it stands. If it is not complete, continue — call the
tools, then answer. Any other words REPLACE the reply above as your entire
delivered result: restate in full, never a summary.`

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
  redact?: Redactor
  trace?: Trace
  budgets?: Partial<Budgets>
}

export class Machine {
  readonly tape: Tape
  /** The main line: the branch the machine resumes and the outside steps. */
  readonly main: Branch
  /** The tape's blob store; data blocks reference into it. */
  readonly blobs: BlobStore
  private readonly model: Model
  private readonly peripheral: Peripheral
  private readonly redact: Redactor
  private readonly trace: Trace
  private readonly budgets: Budgets
  /** The organs, each hiding its own decision — wired at birth. */
  private readonly eye: Eye
  private readonly runs: Runs
  private readonly sys: Sys
  /**
   * The eye: the newest main-line block the machine's latest turn had in
   * view — set at every view build, so when a turn ends it names exactly
   * what that turn saw. The reactive law reads it: a wake over a line
   * already seen is a no-op, and input past `saw` is what earns another
   * turn. Coverage is a fact the machine states, never something the
   * outside re-derives — and a register, not RAM: it lives beside the
   * heads and survives a restart.
   */
  get saw(): Hash | undefined {
    return this.tape.saw
  }
  /**
   * The mailbox: turns and deliveries on the machine's line run one at a
   * time, in arrival order — the core's guarantee about head advancement
   * (§10, §14): serialize, never race. Steps are too expensive to retry.
   */
  private chain: Promise<unknown> = Promise.resolve()
  /** Mailbox entries admitted and not yet finished — the busy truth. */
  private inFlight = 0

  constructor(deps: MachineDeps) {
    this.tape = deps.tape
    if (!deps.tape.blobs) throw new Error('the machine needs a tape with a blob store')
    this.blobs = deps.tape.blobs
    this.model = deps.model
    this.peripheral = deps.peripheral
    this.redact = deps.redact ?? ((t) => t)
    this.trace = deps.trace ?? {}
    this.budgets = { ...BUDGETS, ...deps.budgets }
    // Resume where main stood — from the head table; a fresh tape starts empty.
    this.main = new Branch(deps.tape, deps.tape.heads.get('main'), 'main')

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
      focus: (branch) => this.eye.focusOf(branch),
    }
    this.runs = new Runs({
      tape: deps.tape,
      main: this.main,
      budgets: this.budgets,
      peripheral: this.peripheral,
      redact: this.redact,
      // Detached runs alone carry the grace: a synchronous caller reads
      // its result in the same turn and re-calls cheaply; a respawn is
      // the expensive recovery.
      step: (name, entry, img, args, branch, site, by) =>
        this.runPrompt(name, entry, img, args, branch, site, by, 0, this.budgets.graces),
      queued: (work) => this.queued(work),
      turn: () => this.turnRaw('berry', this.main),
    })

    // Step provenance (§2): which model acts is machine configuration —
    // recorded on the tape when it changes, never per block. A block's
    // provenance is the nearest config/model cell up its chain; the key is
    // no reader's — the image ignores it, the tape remembers it.
    const cfg = { id: deps.model.id, ...(deps.model.config ?? {}) }
    let prior: unknown
    for (const b of this.tape.chain(this.main.tip)) {
      if (b.type === 'set' && b.payload?.key === 'config/model') {
        prior = b.payload.value
        break
      }
    }
    if (JSON.stringify(prior) !== JSON.stringify(cfg))
      this.main.append('set', { key: 'config/model', value: cfg }, 'core')

    // The eye normally survives in the register file; without it (a fresh
    // tape, an operator's rewind) a conservative eye derives from the tape
    // itself: the machine's newest words on main — everything at or before
    // them is answered-for. At least once, never a lost act: an arrival the
    // register would have caught stays past the derived eye and earns its
    // turn; a lost register costs at most one redundant turn.
    if (!this.tape.saw) {
      for (const b of this.tape.chain(this.main.tip)) {
        if (b.type === 'assistant') {
          this.tape.setSaw(b.hash)
          break
        }
      }
    }
  }

  /** Runs work in the mailbox: after everything queued so far, failures contained. */
  private queued<T>(work: () => Promise<T>): Promise<T> {
    this.inFlight++
    const done = () => {
      this.inFlight--
    }
    const p = this.chain.then(work, work)
    p.then(done, done)
    this.chain = p.then(
      () => undefined,
      () => undefined,
    )
    return p
  }

  /** True while any mailbox work or detached job is alive — the operator's guard. */
  get busy(): boolean {
    return this.inFlight > 0 || this.runs.pending
  }

  /** Names of detached jobs alive in this process — the operator's guard. */
  get jobs(): string[] {
    return this.runs.jobs
  }

  /** Re-step the runs the register file still holds — work a crash cut short. */
  resume(): string[] {
    return this.runs.resume()
  }

  /** Quiescence: resolves when no job runs and the mailbox is drained. */
  async settled(): Promise<void> {
    while (this.runs.pending) {
      await this.runs.all()
      await this.chain
    }
    await this.chain
  }

  /**
   * The reactive law: a turn is earned by unseen INPUT — foreign words or
   * bytes on main past what the machine's latest turn had in view, or a
   * fault result it never saw (a broken button is the machine's problem).
   * The machine's own trace (by "core") is output, not input: an abort
   * block never earns a turn, by authorship — not by deduplication.
   */
  private pending(): boolean {
    const sawAt = this.saw ? (this.tape.indexOf(this.saw) ?? -1) : -1
    for (const b of this.tape.chain(this.main.tip)) {
      if ((this.tape.indexOf(b.hash) ?? 0) <= sawAt) break
      if (input(b)) return true
      if (b.type === 'result' && b.payload?.fault === true) return true
    }
    return false
  }

  /**
   * A wake: catch the machine up with its line. Queued like any turn, and a
   * no-op when the line holds nothing unseen — consecutive wakes collapse
   * by construction, and a wake over a seen line costs nothing. The one
   * entrance the outside has: input lands on the tape at the act; waking is
   * merely scheduling the catching-up.
   */
  wake(): Promise<void> {
    return this.queued(async () => {
      if (this.pending()) await this.turnRaw('berry', this.main)
    })
  }

  /**
   * One turn of an agent on a branch: step until it answers with text and no
   * calls. Turns on the machine's line go through the mailbox — one at a
   * time with job deliveries, in arrival order.
   */
  async turn(by = 'berry', branch: Branch = this.main): Promise<string> {
    return branch === this.main ? this.queued(() => this.turnRaw(by, branch)) : this.turnRaw(by, branch)
  }

  /**
   * The turn body. The image is refolded every step — a cell laid this
   * turn is callable on the very next step.
   */
  private async turnRaw(by: string, branch: Branch): Promise<string> {
    this.eye.focusOf(branch).clear()
    const table = (at?: Hash) => foldImage(this.tape, at ?? branch.tip).tools
    try {
      return await this.loop(
        branch,
        by,
        this.budgets.turnSteps,
        0,
        0,
        () => {
          if (branch === this.main && branch.tip) this.tape.setSaw(branch.tip)
          const img = foldImage(this.tape, branch.tip)
          return {
            system: [...img.system.values()].join('\n\n'),
            tools: Object.entries(img.tools)
              .filter(([, e]) => visibleTo(e.value, 'model'))
              .map(([n, e]) => decl(n, e.value)),
            messages: this.eye.sight(
              branch,
              by,
              messages(this.tape, branch.tip, this.budgets, undefined, img.view.get('floor')),
            ),
          }
        },
        table,
      )
    } catch (e: any) {
      // A turn that dies leaves its trace: the abort is a block, not a lost
      // return value — the tape is the only output channel there is (§7).
      const message = e instanceof Fault ? e.message : this.redact(String(e?.message ?? e))
      branch.append('user', `fault: ${message}`, 'core')
      if (e instanceof Fault) return `fault: ${message}`
      throw e
    }
  }

  /**
   * A screen event calls a tool: the periphery's DMA into dispatch — no model
   * step runs. Admitted only for tools whose visibility includes "surface";
   * systools are never surface-callable. The call and its result land on the
   * main line like any other (screen.md §3).
   */
  async invoke(name: string, args: Record<string, unknown>): Promise<string> {
    const table = (at?: Hash) => foldImage(this.tape, at ?? this.main.tip).tools
    // The id is minted inside the mailbox: two events admitted in one
    // breath must not read the same tape length and share one id.
    return this.queued(() => {
      const call: Call = {
        id: `srf_${this.tape.blocks.length.toString(36)}`,
        tool: name,
        args: JSON.stringify(args ?? {}),
      }
      return this.dispatch(call, this.main, 'port', 0, table, 'surface')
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
    const at = resolve(this.tape, addr, this.main.tip)
    if (!at) return { text: '', tools: {} }
    return imageAt(this.tape, at, from ?? at)
  }

  /** The step loop shared by turns and called tools; only the view differs. */
  private async loop(
    branch: Branch,
    owner: string,
    steps: number,
    depth: number,
    graces: number,
    view: () => Context,
    table: (at?: Hash) => Table,
  ): Promise<string> {
    let worked = false
    for (let i = 0; i < steps; i++) {
      const ctx = view()
      this.trace.step?.(i + 1, ctx)
      const { text, calls } = await this.model.complete(ctx)

      // What lands is what returns: the trimmed text is the block AND the
      // reply, one value — the quote gate compares against it. A
      // restatement identical to the challenged reply adds nothing: the
      // original block already speaks it, and stands.
      const said = text.trim()
      const stood = this.challenged(branch)
      if (said && said !== stood) branch.append('assistant', said, owner)
      if (!calls.length) {
        // The grace fires only after real work — a run that answers at
        // once is answering, not narrating — and only within its budget.
        if (worked && graces > 0) {
          graces--
          branch.append('user', GRACE, 'core')
          continue
        }
        // Silence over a standing challenge is confirmation: the
        // challenged reply IS the result.
        return said || stood || '(empty)'
      }
      worked = true

      // Systools are ordered acts on the machine: they run before the batch
      // fans out, in emission order among themselves (§6). A systool is a
      // systool only while no edge shadows its cell — the same rule dispatch
      // decides by. Tool calls then fan out: each branches, runs
      // concurrently, and merges back as it completes.
      const t = table(branch.tip)
      const isSystool = (c: Call) => SYSTOOL_NAMES.has(c.tool) && !t[c.tool]?.at
      for (const c of calls) {
        if (isSystool(c)) await this.dispatch(c, branch, owner, depth, table)
      }
      await Promise.all(
        calls.filter((c) => !isSystool(c)).map((c) => this.dispatch(c, branch, owner, depth, table)),
      )
    }
    return fault('step budget exceeded')
  }

  /**
   * The reply a standing challenge holds open: when the line's tip is the
   * grace block, the model's words right above it are what silence
   * confirms. Read from the TAPE, never RAM — a run resumed after a crash
   * mid-challenge confirms exactly the way a live one does.
   */
  private challenged(branch: Branch): string | undefined {
    const tip = branch.tip ? this.tape.get(branch.tip) : undefined
    if (!tip || tip.type !== 'user' || tip.by !== 'core' || tip.payload !== GRACE) return undefined
    const above = tip.parents[0] ? this.tape.get(tip.parents[0]) : undefined
    return above?.type === 'assistant' ? String(above.payload) : undefined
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
  ): Promise<string> {
    const args = (tryParse(call.args || '{}') ?? {}) as Record<string, unknown>
    const site = caller.append('call', { id: call.id, name: call.tool, args: call.args }, by)
    this.trace.call?.(depth, call.tool, args)

    let out = ''
    let isFault = false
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
            ? this.runs.spawn(args, caller, by, site.hash, t)
            : await systool(this.sys, call.tool, args, caller, by)
      } else if (depth >= this.budgets.depth) {
        fault('call nesting too deep')
      } else {
        const img = this.load(at, entry.from)
        if (!img.text)
          fault(`the text of "${call.tool}" is empty — nothing at ${at} to run`)
        const script = code(img.text)
        if (script) {
          // The text names the peripheral: no steps of its own, nothing to
          // merge — the result is a plain block on the caller's line.
          // Foreign text; it passes the redactor before the tape.
          out = this.redact(await this.peripheral.run(call.tool, script, args))
        } else {
          callee = caller.fork(site.hash)
          out = await this.runPrompt(call.tool, entry, img, args, callee, site.hash, by, depth)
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
    // the args as the answer. Inline output is for words that exist
    // nowhere else: code and systool returns, faults, the unsaid.
    const payload: Record<string, unknown> = { id: call.id, name: call.tool }
    if (isFault || !callee?.tip || spoken(this.tape, callee.tip) !== out) payload.output = out
    if (isFault) payload.fault = true
    callee?.tip
      ? caller.merge('result', payload, by, callee.tip)
      : caller.append('result', payload, by)
    this.trace.result?.(depth, out)
    return out
  }

  /** Prose steps on the language processor, on its own branch. */
  private runPrompt(
    name: string,
    entry: Entry,
    img: { text: string; tools: Record<string, Entry> },
    args: Record<string, unknown>,
    callee: Branch,
    site: Hash,
    by: string,
    depth: number,
    graces = 0,
  ): Promise<string> {
    // The args block seeding the branch — laid once, at birth: a resumed
    // line already holds its seed, and a second one would be a second
    // opening message.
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

    return this.loop(
      callee,
      name,
      this.budgets.toolSteps,
      depth + 1,
      graces,
      () => {
        const fimg = fold(callee.tip)
        return {
          system: `${img.text}\n\n${CALL_PROTOCOL}`,
          tools: Object.entries(fimg.tools)
            .filter(([, e]) => visibleTo(e.value, 'model'))
            .map(([n, e]) => decl(n, e.value)),
          // Isolated view: the walk stops at the call site, so the callee sees
          // args and its own steps — not the caller's context. A policy, not
          // architecture (§6 of the concept). Its own floor grounds it too.
          messages: this.eye.sight(
            callee,
            name,
            messages(this.tape, callee.tip, this.budgets, site, fimg.view.get('floor')),
          ),
        }
      },
      table,
    )
  }
}
