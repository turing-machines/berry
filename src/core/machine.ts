import type { Block, Hash } from './block.ts'
import { fromBase64, toBase64, utf8Decode, utf8Encode } from './bytes.ts'
import { code, foldImage, imageAt, input, resolve, visibleTo, type Entry } from './image.ts'
import type {
  BlobStore,
  Call,
  Peripheral,
  Model,
  Redactor,
  Context,
  ToolDecl,
  Message,
  Trace,
} from './ports.ts'
import { Branch, Tape } from './tape.ts'
import { BUDGETS, closes, messages, spoken, stringify, tryParse, type Budgets } from './view.ts'

/**
 * The core: the six systools, tool dispatch, the calling convention, the step
 * loop, and the mailbox — turns and job deliveries on the machine's line run
 * one at a time, in arrival order (§10, §14). Pure orchestration over the
 * ports — no platform APIs.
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
 * A fault: the machine refusing an act, as control flow. Dispatch catches it
 * and appends a result block with { fault: true } — the #GP analog (§6);
 * fault-ness is a field on the block, never a prefix to sniff.
 */
class Fault extends Error {}
function fault(message: string): never {
  throw new Fault(message)
}

/**
 * The systools: the operations no model can perform for itself. The core
 * holds only their implementations — their interfaces are ordinary cells
 * (genesis seeds them, without an entry point), so an image that lacks the
 * cell lacks the systool: visible, revocable, equipped per agent like anything
 * else. A cell with no entry point whose key is not here is a dead key.
 */
const SYSTOOL_NAMES: ReadonlySet<string> = new Set([
  'sys_ref',
  'sys_read',
  'sys_set',
  'sys_spawn',
  'sys_in',
  'sys_out',
])

/**
 * A tools cell declared to a step: the name and the value as written —
 * nothing else. Schemas are content; the core neither validates nor
 * understands them. The driver renders this into whatever dialect its
 * processor speaks, the way a chat template does.
 */
const decl = (name: string, value: unknown): ToolDecl => ({ name, value })

/**
 * A block's face in a read: address, type, author — and its parents, the
 * edges an audit walks. A result's second parent is the callee's tip, so
 * the call topology is readable from inside, not only from a display.
 */
const header = (b: Block): string =>
  `[${b.hash} ${b.type} by ${b.by}${b.parents.length ? ` ← ${b.parents.join(' ')}` : ''}]`

/**
 * What a step may call: its table — interface cells, systool cells included.
 * Declared and dispatched from one set — what the model sees named is
 * exactly what resolves, at the view and at the call alike.
 */
type Table = Record<string, Entry>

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
  /**
   * Data blocks read, per line — read IS the act of refocusing that
   * line's eye. Scoped by branch, never machine-global: a callee's read
   * aims the callee's eye, a job's read never re-aims main's, and main's
   * next turn never blinds a running job. Turn state belongs to the line
   * that owns it.
   */
  private readonly focus = new WeakMap<Branch, Set<Hash>>()
  private focusOf(branch: Branch): Set<Hash> {
    let s = this.focus.get(branch)
    if (!s) this.focus.set(branch, (s = new Set()))
    return s
  }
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
  /** Detached jobs alive in this process, by name; their branches outlive them on the tape. */
  private readonly live = new Map<string, { branch: Branch; run: Promise<void> }>()
  /** Job replies awaiting the mailbox flush onto main. */
  private readonly jobInbox: Array<{ payload: unknown; by: string; from: Hash }> = []
  private flushQueued = false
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
    return this.inFlight > 0 || this.live.size > 0 || this.jobInbox.length > 0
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
    this.focusOf(branch).clear()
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
            messages: this.sight(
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
   * Sight: materialize data blocks as bytes, for the modalities the model
   * declares. The tape carries the address; the step carries the pixels —
   * memory only, never a second copy on the tape. Modality is capability,
   * not policy: an unsupported or over-budget block stays a text head,
   * exactly what a text-only model sees.
   *
   * The eye's default reach is the CURRENT EXCHANGE: data blocks since the
   * last outside input — the attachments that opened it included — carry
   * bytes; older ones stand as heads, one sys_read from the eye. Without
   * this bound a glanced-at screenshot rides every later step of the
   * session as a standing rent. Freshness is decided by the one
   * outside-input predicate the reactive law and the seal share; and
   * bytes are BUDGETED — items alone bound nothing when one block can be
   * megabytes, so the base64 a step carries is capped across all items,
   * freshest first.
   */
  private sight(branch: Branch, owner: string, items: Message[]): Message[] {
    const supports = this.model.modalities ?? []
    if (!supports.length) return items
    let slots = this.budgets.mediaItems
    let budget = this.budgets.mediaBytes
    // The current exchange: newest-first to the opening outside input,
    // through the contiguous run of input blocks that opened it (an
    // upload rides just before the words that ask about it).
    const fresh = new Set<string>()
    let opened = false
    for (const b of this.tape.chain(branch.tip)) {
      const outside = input(b, owner)
      if (opened && !outside) break
      if (outside) opened = true
      const blob = b.type === 'data' ? (b.payload as { blob?: string })?.blob : undefined
      if (blob) fresh.add(blob)
    }
    // Bytes the model asked for (read) outrank bytes that merely scrolled
    // by — a reread data block re-enters the eye even from far off-window
    // and from exchanges long past.
    const seen = new Set<string>()
    for (const hash of [...this.focusOf(branch)].reverse()) {
      if (slots <= 0) break
      const b = this.tape.get(hash)
      if (b?.type !== 'data') continue
      const { blob, size, media, name } = b.payload as {
        blob?: string
        size?: number
        media?: string
        name?: string
      }
      if (!media || !blob || !supports.some((p) => media.startsWith(p))) continue
      const bytes = this.blobs.load(blob)
      if (bytes === undefined) continue
      seen.add(blob)
      const head = `[${hash} data by ${b.by}] ${size ?? '?'} bytes (${media})${name ? ` ${name}` : ''}`
      if (bytes.length > budget) {
        // An explicit ask deserves the answer stated: the head returns,
        // the bytes did not fit beside what is already in the eye.
        items.push({ role: 'data', text: `${head} — reread, but beyond the eye's byte budget this step`, media, blob })
        continue
      }
      budget -= bytes.length
      items.push({ role: 'data', text: `${head} — reread, in view`, media, blob, bytes })
      slots--
    }
    for (let i = items.length - 1; i >= 0 && slots > 0; i--) {
      const it = items[i]!
      if (it.role !== 'data' || !it.media || !it.blob || it.bytes) continue
      if (!fresh.has(it.blob)) continue
      if (seen.has(it.blob) || !supports.some((p) => it.media!.startsWith(p))) continue
      const bytes = this.blobs.load(it.blob)
      if (bytes === undefined || bytes.length > budget) continue
      budget -= bytes.length
      items[i] = { ...it, bytes }
      slots--
    }
    return items
  }

  /**
   * The image loaded at an address: resolve, fold. A data head speaks its
   * decoded bytes through the tape itself, so sys_in(from),
   * sys_ref("text/<name>"), sys_set(at: "text/<name>") makes a script the
   * peripheral holds into a tool — the tape carries the reference, the
   * blob store the text.
   */
  load(addr: string, from?: Hash): { text: string; tools: Record<string, Entry> } {
    const at = this.resolve(addr, this.main.tip)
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
      const at = addr === undefined ? undefined : this.resolve(addr, caller.tip)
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
            : await this.systool(call.tool, args, caller, by)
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
          messages: this.sight(
            callee,
            name,
            messages(this.tape, callee.tip, this.budgets, site, fimg.view.get('floor')),
          ),
        }
      },
      table,
    )
  }

  // ── the sixth systool: spawn — the detached call ──────────────────────────────

  /**
   * The detached call (§6): fork at the site, seed the args, bind the name,
   * and step the callee in the background — the call that returns a name
   * instead of a result. Resolution runs against the caller's own table
   * and refs, so spawning amplifies no authority; the reply arrives later through the
   * mailbox as a message from the job.
   */
  private spawn(
    args: Record<string, unknown>,
    caller: Branch,
    by: string,
    site: Hash,
    t: Table,
  ): string {
    // A systool takes addresses and asks nothing about what lies there: a
    // cell key spawns what its cell attaches, and any durable name or
    // hash spawns the block it names — no cell needed first.
    const given = String(args.at ?? '')
    const entry = t[given]
    const addr = String(entry?.at ?? given)
    const at = this.resolve(addr, caller.tip)
    if (!at)
      fault(`nothing at "${given}" to spawn — pass a cell key, a durable name, or a block hash`)
    // The seal: a table entry anchors at its declaring cell; a bare name
    // anchors at the ref block that bound it — either binding is the birth
    // certificate the equipment folds back from. Bounded by the site: a
    // ref a concurrent line lands a moment later must not become this
    // run's birth certificate.
    const seal = entry?.from ?? this.binding(addr, site)
    const img = this.load(at, seal)
    if (!img.text) fault(`the text at "${given}" is empty — nothing to run`)
    const script = code(img.text)
    if (this.live.size >= this.budgets.jobs)
      fault(`the job table is full (${this.live.size} running) — wait for a reply, or spawn less at once`)
    // Naming reads the caller's INTENT, never faults on a taken name:
    // models reuse memorable names, and a refusal whose recovery is
    // mechanical (add a suffix) is a refusal the machine absorbs. A taken
    // name is qualified with the site — always fresh — and the ack states
    // the name that stands.
    const asked = typeof args.name === 'string' && args.name ? args.name : `${given}@${site.slice(0, 12)}`
    const name =
      this.tape.heads.has(asked) || this.tape.names.has(asked)
        ? `${asked}@${site.slice(0, 12)}`
        : asked
    const deliver =
      args.deliver == null || args.deliver === 'main'
        ? 'main'
        : args.deliver === 'none'
          ? null
          : this.tape.heads.has(String(args.deliver))
            ? String(args.deliver)
            : fault(
                `deliver must be "main", "none", or a living line's name — no line is named "${args.deliver}"`,
              )
    const raw = typeof args.args === 'string' ? tryParse(args.args) : args.args
    const jobArgs =
      raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}

    // Creating the branch is ref; initiating the run is this systool's act.
    // One background mechanism for everything: prose steps on its own
    // line; code runs once on the peripheral, its result a block on the
    // same named branch — either way the reply delivers the same. The
    // register is written BEFORE the birth ref: a crash between the two
    // leaves a resumable run whose name the head still resolves — the
    // reverse order would leave a named run no restart ever pays.
    const branch = new Branch(this.tape, site, name)
    this.tape.setRun(name, site)
    caller.append('ref', { name, at: site }, by)
    const work = this.runWork({ name, given, entry, addr, seal, img, script, jobArgs, branch, site, by })
    const run = this.runJob(name, work, branch, deliver, site)
    this.live.set(name, { branch, run })
    // The birth manifest: the table the callee was born with is a fact the
    // machine states at the birth — never something the spawner re-derives
    // or, worse, assumes. A missing tool is visible right here.
    const manifest = script
      ? ''
      : Object.keys(img.tools).length
        ? ` with tools: ${Object.keys(img.tools).join(', ')}`
        : ' with no tools — only itself'
    return `spawned "${name}"${manifest} — it runs detached; sys_read("${name}", {depth: 30}) watches it${
      deliver === 'main'
        ? '; its reply will arrive as a message and wake this line'
        : deliver
          ? `; its reply will land on "${deliver}"`
          : '; it delivers nowhere — read it by name when you need it'
    }`
  }

  /** The work of a run — the one closure spawn and resume share: code runs
   * once on the peripheral, prose steps on the run's own line. */
  private runWork(run: {
    name: string
    given: string
    entry: Entry | undefined
    addr: string
    seal: Hash | undefined
    img: { text: string; tools: Record<string, Entry> }
    script: string | undefined
    jobArgs: Record<string, unknown>
    branch: Branch
    site: Hash
    by: string
  }): () => Promise<string> {
    const { name, given, entry, addr, seal, img, script, jobArgs, branch, site, by } = run
    return script
      ? async () => {
          if (branch.tip === site) branch.append('user', stringify(jobArgs), by)
          const out = this.redact(await this.peripheral.run(name, script, jobArgs))
          branch.append('result', { id: name, name: given, output: out }, name)
          return out
        }
      : () =>
          // The fixpoint carries the same address and seal: a job calling
          // its own name re-equips exactly as it was born. Detached runs
          // alone carry the grace: a synchronous caller reads its result
          // now and re-calls cheaply; a respawn is the expensive recovery.
          this.runPrompt(
            name,
            entry ?? { value: null, at: addr, ...(seal ? { from: seal } : {}) },
            img,
            jobArgs,
            branch,
            site,
            by,
            0,
            this.budgets.graces,
          )
  }

  /** A job's life: the work, then delivery — never a thrown escape. */
  private async runJob(
    name: string,
    work: () => Promise<string>,
    branch: Branch,
    deliver: string | null,
    site: Hash,
  ): Promise<void> {
    let out: string
    let died = false
    try {
      out = await work()
    } catch (e: any) {
      died = true
      out = `fault: ${e instanceof Fault ? e.message : this.redact(String(e?.message ?? e))}`
    }
    this.live.delete(name)
    try {
      // A target line that closed while the run worked cannot receive —
      // the reply falls back to main: never a lost reply.
      if (deliver !== null && deliver !== 'main' && !this.tape.heads.has(deliver)) deliver = 'main'
      // The run's ledger, one walk: the calls made and faulted (the
      // envelope's HEALTH — facts the machine holds for free, landing where
      // the author decides what happens next), and the newest block that
      // provably SPEAKS the reply — the quote gate. The gate SEARCHES the
      // line instead of assuming the tip: a standing challenge leaves the
      // reply one block up, and what the delivery quotes and the closing
      // ref binds must be the work, never the machine's protocol prose. No
      // match — a fault, an unsaid reply — and the words ride inline: they
      // exist nowhere else.
      let made = 0
      let faulted = 0
      let replyAt: Hash | undefined
      for (const b of this.tape.chain(branch.tip)) {
        if (b.hash === site) break
        if (b.type === 'call') made++
        if (b.type === 'result' && b.payload?.fault === true) faulted++
        if (!died && replyAt === undefined && spoken(this.tape, b.hash) === out) replyAt = b.hash
      }
      const quotedAt = replyAt ?? branch.tip!
      if (deliver === null) {
        // Nothing owed: the run's register clears with the work itself,
        // and the finished line closes.
        this.tape.dropRun(name)
        this.closeRun(name, quotedAt)
        return
      }
      const health = made
        ? ` — ${made} call${made === 1 ? '' : 's'}${faulted ? `, ${faulted} faulted` : ''}`
        : ''
      // The delivery is a QUOTING message: the envelope rides the block,
      // the reply itself stays where it was said — the block the walk
      // found, named by the merge's second parent and materialized by
      // every projection.
      const reply = died
        ? `[job ${name} fault${health}] ${out}`
        : replyAt
          ? { head: `[job ${name} done${health}]` }
          : `[job ${name} done${health}] ${out}`
      if (deliver !== 'main') {
        // Delivery to a named line: the reply merges there as a message from
        // the job, and the line's observers materialize it (§7 — output is
        // reading). No model turn wakes; only main has a stepper to wake.
        // The register clears only once the delivery is ON the tape.
        new Branch(this.tape, this.tape.heads.get(deliver), deliver).merge(
          'user',
          reply,
          name,
          quotedAt,
        )
        this.tape.dropRun(name)
        this.closeRun(name, quotedAt)
        return
      }
      this.jobInbox.push({ payload: reply, by: name, from: quotedAt })
    } catch {
      // A delivery the store refused (disk, registers) must not escape as
      // an unhandled rejection — "never a thrown escape" is this
      // function's own contract. The register still holds the run: the
      // debt stands, and the next start's resume() pays it.
      return
    }
    if (this.flushQueued) return
    this.flushQueued = true
    // One flush merges every pending reply, then a single turn wakes the
    // owner with all of them in view — a hundred completions, few turns.
    // Each run's register clears the moment its delivery is on the tape:
    // a crash mid-flush re-steps only what is still owed.
    void this.queued(async () => {
      this.flushQueued = false
      for (const m of this.jobInbox.splice(0)) {
        this.main.merge('user', m.payload, m.by, m.from)
        this.tape.dropRun(m.by)
        this.closeRun(m.by, m.from)
      }
      await this.turnRaw('berry', this.main)
    }).catch(() => {}) // a wake that dies has left its fault block on the line
  }

  /**
   * The line's closing act, after its delivery is on the tape: the name
   * re-binds to the block that speaks the reply (the finished tip when
   * nothing does) — reading by name keeps meeting the WORK, never a
   * protocol block left standing at the tip — and the head retires: a
   * head is the machine's promise that a line may still advance, and a
   * delivered run never will. Content outlives state; the register file
   * holds only the living.
   */
  private closeRun(name: string, tip: Hash): void {
    try {
      new Branch(this.tape, this.tape.heads.get(name) ?? tip, name).append(
        'ref',
        { name, at: tip },
        name,
      )
      this.tape.dropHead(name)
    } catch {
      // A refused closing write leaves the head standing — stale state,
      // never lost content; the line still reads by its head.
    }
  }

  /** Names of detached jobs alive in this process — the operator's guard. */
  get jobs(): string[] {
    return [...this.live.keys()]
  }

  /**
   * Re-step the runs the register file still holds — work a crash cut
   * short. The site block names the address, the arguments and the
   * delivery; the run's branch holds every step taken so far; so
   * resumption is replay, not recovery. Code that finished before the
   * crash (its result is the head of its line) delivers without touching
   * the peripheral twice; a delivery target that no longer lives falls
   * back to main — at least once, never a lost reply. The operator calls
   * this once at start; a run already alive in this process is skipped.
   */
  resume(): string[] {
    const resumed: string[] = []
    for (const [name, site] of [...this.tape.runs]) {
      if (this.live.has(name)) continue
      const call = this.tape.get(site)
      const head = this.tape.heads.get(name)
      if (!call || !head) {
        this.tape.dropRun(name)
        continue
      }
      const a = (tryParse(String((call.payload as { args?: unknown })?.args ?? '{}')) ??
        {}) as Record<string, unknown>
      const given = String(a.at ?? '')
      const raw = typeof a.args === 'string' ? tryParse(a.args) : a.args
      const jobArgs =
        raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
      const deliver =
        a.deliver == null || a.deliver === 'main'
          ? 'main'
          : a.deliver === 'none'
            ? null
            : this.tape.heads.has(String(a.deliver))
              ? String(a.deliver)
              : 'main'
      // The same derivation the spawn ran: the table at the site, the seal
      // at the binding before it — the run re-equips exactly as it was born.
      const t = foldImage(this.tape, site).tools
      const entry = t[given]
      const addr = String(entry?.at ?? given)
      const at = this.resolve(addr, site)
      const seal = entry?.from ?? this.binding(addr, site)
      const img = at ? this.load(at, seal) : { text: '', tools: {} }
      const branch = new Branch(this.tape, head, name)
      const headBlock = this.tape.get(head)
      // Finished means the RUN's own completion: a code run ends in a
      // result whose id IS the run's name. An inner tool result on a prose
      // line also wears the run's `by` — the id is what tells them apart,
      // or a crash after an inner call would deliver its noise as the reply.
      const finished =
        headBlock?.type === 'result' &&
        headBlock.by === name &&
        (headBlock.payload as { id?: unknown })?.id === name
          ? String((headBlock.payload as { output?: unknown })?.output ?? '')
          : undefined
      const work =
        finished !== undefined
          ? async () => finished
          : img.text
            ? this.runWork({ name, given, entry, addr, seal, img, script: code(img.text), jobArgs, branch, site, by: call.by })
            : async (): Promise<string> =>
                fault(`the text of "${given}" is gone — nothing left to resume`)
      const run = this.runJob(name, work, branch, deliver, site)
      this.live.set(name, { branch, run })
      resumed.push(name)
    }
    return resumed
  }

  /**
   * The newest ref block binding a durable name — the seal for
   * spawn-by-name, bounded by the act that asks: only a ref already on the
   * tape BEFORE the site can be a birth certificate, never one a
   * concurrent line lands a moment later.
   */
  private binding(name: string, before?: Hash): Hash | undefined {
    const cap = (before ? this.tape.indexOf(before) : undefined) ?? this.tape.blocks.length
    for (let i = cap - 1; i >= 0; i--) {
      const b = this.tape.blocks[i]!
      if (b.type === 'ref' && b.payload?.name === name) return b.hash
    }
    return undefined
  }

  /** Quiescence: resolves when no job runs and the mailbox is drained. */
  async settled(): Promise<void> {
    while (this.live.size || this.jobInbox.length || this.flushQueued) {
      await Promise.all([...this.live.values()].map((j) => j.run))
      await this.chain
    }
    await this.chain
  }

  // ── systools ──────────────────────────────────────────────────────────────────

  private async systool(name: string, args: any, branch: Branch, by: string): Promise<string> {
    if (name === 'sys_set') {
      // A cell is a key and a value — no shape is enforced on either side
      // of it: the fold reads what it understands, a badly written value
      // makes a badly declared tool, and that is its author's own error.
      if (typeof args.key !== 'string' || !args.key)
        fault('sys_set needs "key" — a path like "tools/<name>" or "system/<name>"')
      const raw = typeof args.value === 'string' ? tryParse(args.value) : (args.value ?? null)
      // Providers force "value" to be an object, so a model that means null
      // can only say {} — read the empty object as the removal it intends.
      const value =
        raw && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).length === 0
          ? null
          : raw
      // The entry point rides in the payload AS GIVEN: a durable name
      // follows its ref at every call — re-binding upgrades the tool — a
      // hash pins one text forever. The merge's second parent records
      // what the address resolved to at this moment: provenance, and the
      // proof it resolved at all.
      let at: Hash | undefined
      if (args.at != null && String(args.at) !== '') {
        at = this.resolve(String(args.at), branch.tip)
        if (!at) fault(`nothing named "${args.at}" to attach — pass a durable name or a block hash`)
      }
      const payload = { key: args.key, value, ...(at ? { at: String(args.at) } : {}) }
      const b = at ? branch.merge('set', payload, by, at) : branch.append('set', payload, by)
      // The reply states what the fold will see: bare of value AND address
      // is a clearing; an address alone lays a live bare link — and a cell
      // with an entry point states what stands at it, the binding-ack law.
      if (value === null && !at) return `cleared ${args.key}`
      return at
        ? `${args.key} → ${b.hash} — at "${args.at}": ${this.glimpse(at)}`
        : `${args.key} → ${b.hash}`
    }

    if (name === 'sys_ref') {
      if (typeof args.name !== 'string' || !args.name)
        fault('sys_ref needs "name" — the durable name to bind')
      // A line's head is not a name: it moves only by the line's own steps.
      // The gesture "bind a name" cannot express "move a line" — refused at
      // the gesture, so hijacking a running line is unrepresentable.
      if (this.tape.heads.has(args.name))
        fault(`"${args.name}" is a line — a head moves only by its line's own steps; choose another name`)
      let at: Hash | undefined
      if (args.at != null && String(args.at) !== '') {
        // An explicit target that does not resolve is a mistake to surface,
        // never something to paper over with a guess.
        at = this.resolve(String(args.at), branch.tip)
        if (!at)
          fault(
            `nothing named "${args.at}" — pass a durable name, a cell key, or a block hash; omit "at" to name the newest block you produced`,
          )
      } else {
        // The intent of a bare ref is "name what I just produced" — and the
        // artifact is a data block when it was just brought in, not the message
        // announcing it. Content blocks only: calls and results are the
        // calling convention's plumbing, never the referent — no content
        // yet is a loud fault, never a bind to the plumbing.
        for (const b of this.tape.chain(branch.tip)) {
          if ((b.type === 'assistant' || b.type === 'data') && b.by === by) {
            at = b.hash
            break
          }
        }
        if (!at) fault('nothing to name yet — say the content or sys_in it first; a bare sys_ref names it')
      }
      branch.append('ref', { name: args.name, at }, by)
      return `${args.name} → ${at} — ${this.glimpse(at)}`
    }

    if (name === 'sys_read') {
      const given = String(args.at ?? '')
      const hash = this.resolve(given, branch.tip)
      if (hash && this.tape.get(hash)?.type === 'data') this.focusOf(branch).add(hash)
      if (!hash) {
        // A systool is callable but is not tape content — say so, or the model
        // concludes the systool does not exist at all.
        if (SYSTOOL_NAMES.has(String(args.at)))
          fault(
            `"${args.at}" is a systool — part of the machine, not tape content. It is always callable; there is nothing to read.`,
          )
        const img = foldImage(this.tape, branch.tip)
        fault(
          `nothing named "${args.at}". Known names: ${
            [...this.tape.names.keys(), ...this.tape.heads.keys(), ...Object.keys(img.tools)].join(', ') || '(none)'
          }. The systools (${[...SYSTOOL_NAMES].join(', ')}) are always callable.`,
        )
      }
      // Liveness is a fact the machine STATES wherever the model looks — a
      // closed line must never read like a running one: the closing ref is
      // the tip's child, invisible to a backward walk, so without this
      // line a reader waiting on a finished run would wait forever. The
      // closing act's signature is structural — closes(), the one liveness
      // reader every projection shares.
      let status = ''
      if (this.tape.heads.has(given)) {
        status = `[line "${given}" is LIVE — it may still advance; read again for newer blocks]`
      } else if (this.tape.names.has(given)) {
        const bound = this.binding(given)
        const b = bound ? this.tape.get(bound) : undefined
        if (b && closes(b) === given)
          status = `[line "${given}" is CLOSED — it ended and will never advance; nothing further will arrive from it]`
      }
      const out: string[] = []
      const depth = Math.max(0, Number(args.depth ?? 0))
      let i = 0
      for (const b of this.tape.chain(hash)) {
        if (i++ > depth) break
        out.push(b.type === 'data' ? this.showData(b) : `${header(b)}\n${stringify(b.payload)}`)
      }
      // Paged: the page, not the block, is what must fit the window — read
      // is the one gesture that reaches any length, so nothing is clipped
      // before paging: however long the content, every page of it exists.
      // The hint carries the whole question — and PINS it by hash: a name
      // resolves to a moving head, and page two of a moving walk is a
      // different walk. The name stays the way to a fresh look.
      const whole = (status ? [status, ...out] : out).join('\n\n')
      const from = Math.max(0, Number(args.from ?? 0))
      const page = Math.max(1, this.budgets.block - 200)
      const slice = whole.slice(from, from + page)
      return from + page < whole.length
        ? `${slice}\n… [${whole.length - from - page} chars left — sys_read("${hash}", {${
            depth ? `depth: ${depth}, ` : ''
          }from: ${from + page}}) continues]`
        : slice || '(empty)'
    }

    // in/out: the machine's port I/O — bytes cross between the peripheral
    // and the tape without passing through a model's context. The machine
    // knows blobs and opaque peripheral addresses — what an address names
    // (a file, a device) is the peripheral's own affair, and so is the
    // display name it reports. The tape block carries only a reference;
    // the bytes live in the blob store beside it.

    if (name === 'sys_in') {
      // sys_in moves bytes, period. Binding a name is ref's concept — one
      // mechanism per concept — and a bare ref right after names the data
      // just brought in.
      if (typeof args.from !== 'string' || !args.from)
        fault('sys_in needs "from" — a peripheral address. Your own text is already on the tape; sys_ref names it.')
      const loaded = await this.peripheral.load(args.from)
      const { blob, size } = this.blobs.save(loaded.data)
      const media = typeof args.media === 'string' && args.media ? args.media : loaded.media
      const payload: Record<string, unknown> = { blob, size }
      if (media) payload.media = media
      if (loaded.name) payload.name = loaded.name
      const b = branch.append('data', payload, by)
      // An empty sys_in is total — an empty file is legal — but it is
      // almost always the wrong address; the smell is named at the cause.
      return size === 0
        ? `0 bytes in → ${b.hash} — EMPTY: check the address; your own text never needs sys_in — a bare sys_ref names it`
        : `${size} bytes in → ${b.hash} — sys_ref(name) binds a durable name to it`
    }

    if (name === 'sys_out') {
      const hash = this.resolve(String(args.at ?? ''), branch.tip)
      if (!hash) fault(`nothing named "${args.at}"`)
      if (typeof args.to !== 'string' || !args.to)
        fault('sys_out needs "to" — a peripheral address to write to. To look at content, use sys_read.')
      const b = this.tape.get(hash)!
      const data =
        b.type === 'data'
          ? this.blobs.load(String(b.payload?.blob ?? ''))
          : toBase64(utf8Encode(stringify(b.payload)))
      if (data === undefined) fault(`blob of ${b.hash} is missing from the blob store`)
      return `${await this.peripheral.store(args.to, data)} bytes out → ${args.to}`
    }

    return fault(`unknown systool ${name}`)
  }

  /**
   * A block's face and a breath of its content — what every binding ack
   * states, so a name bound to the wrong block is visible AT THE ACT, not
   * at the first read that meets it: a bare ref lands on a throwaway
   * status line, and only the ack can say so while the author still looks.
   */
  private glimpse(at: Hash): string {
    const b = this.tape.get(at)
    if (!b) return '(missing)'
    if (b.type === 'data') {
      const { size, media, name } = b.payload as { size?: number; media?: string; name?: string }
      return `data${name ? ` "${name}"` : ''} (${size ?? '?'} bytes${media ? `, ${media}` : ''})`
    }
    const line = (spoken(this.tape, at) ?? stringify(b.payload)).replace(/\s+/g, ' ').trim()
    const cut = line.length > 72 ? `${line.slice(0, 72)}…` : line
    return `${b.type} by ${b.by}${cut ? `: "${cut}"` : ' (empty)'}`
  }

  /** Data blocks hold a reference; read shows the text behind it, or the size. */
  private showData(b: Block): string {
    const { blob, size, media } = b.payload as { blob?: string; size?: number; media?: string }
    const head = `${header(b)} ${size ?? '?'} bytes${media ? ` (${media})` : ''}`
    const data = this.blobs.load(String(blob ?? ''))
    if (data === undefined) return `${head} — blob missing`
    const text = utf8Decode(fromBase64(data))
    // Blob bytes are stored bit-exact, but decoded text is about to become
    // a block — the one core path where foreign text enters the tape. Never
    // clipped here: read's own paging bounds the result, and a pre-clip
    // would leave the tail of a long blob unreachable by any gesture.
    return text !== null
      ? `${head}\n${this.redact(text)}`
      : `${head} — binary; sys_out(at, to) writes it out to the peripheral`
  }

  /** Addresses mean one thing everywhere — image.ts's resolve, on this tape. */
  private resolve(addr: string, tip: Hash | undefined): Hash | undefined {
    return resolve(this.tape, addr, tip)
  }
}
