import type { Block, Hash } from './block.ts'
import { fromBase64, toBase64, utf8Decode, utf8Encode } from './bytes.ts'
import { bodyOf, foldImage, REGIONS, toolsOf, visibleTo, type Descriptor } from './image.ts'
import type {
  BlobStore,
  Call,
  Peripheral,
  Model,
  Redactor,
  StepInput,
  ToolDecl,
  TranscriptItem,
  Trace,
} from './ports.ts'
import { Branch, Tape } from './tape.ts'
import { BUDGETS, clip, stringify, substitute, transcript, tryParse, type Budgets } from './view.ts'

/**
 * The kernel: the six gates, tool dispatch, the calling convention, the step
 * loop, and the mailbox — turns and job deliveries on the machine's line run
 * one at a time, in arrival order (§10, §14). Pure orchestration over the
 * ports — no platform APIs.
 *
 * Rust: struct Machine<P: Model, X: Peripheral> { tape, model, … }.
 */

/**
 * The calling convention, stated to every callee. Not policy — the ABI of
 * being called: a reply without tool calls ends the call, and its text is
 * what merges back to the caller. It lives here, not on the tape, because it
 * is the prose form of what the loop below mechanically does (§6).
 */
const CALL_PROTOCOL = `[machine protocol] You are running as a tool on the machine's tape. A reply
without tool calls ENDS this call, and its text merges back to the caller as
your entire result. If the job needs your tools, call them now — a reply that
only announces a plan delivers that announcement as the result.`

/**
 * A fault: the machine refusing an act, as control flow. Dispatch catches it
 * and appends a result block with { fault: true } — the #GP analog (§6);
 * fault-ness is a field on the block, never a prefix to sniff.
 */
class Fault extends Error {}
function fault(message: string): never {
  throw new Fault(message)
}

/** The five gates: the operations no model can perform for itself. */
const GATES: ToolDecl[] = [
  {
    name: 'ref',
    description:
      'Bind a durable name to a block so it outlives the context window. Without "at", names the newest block you produced — your last message, or the data you just put.',
    params: {
      name: { description: 'the durable name' },
      at: {
        description: 'optional: block hash or existing name; defaults to the newest block you produced',
        optional: true,
      },
    },
  },
  {
    name: 'read',
    description:
      'Read any block on the tape by name or hash, however far outside the window. Long content comes in pages: continue with "from". Reading a data block also brings its bytes back before your eyes, when your processor supports the modality.',
    params: {
      addr: { description: 'a durable name, the name of a mounted tool, or a block hash' },
      depth: {
        description: 'how many ancestor blocks to include as well',
        kind: 'number',
        optional: true,
      },
      from: {
        description: 'character offset to continue a long block from',
        kind: 'number',
        optional: true,
      },
    },
  },
  {
    name: 'mount',
    description:
      'Change your own fixed part: define or remove a tool (region "tools"), or amend your standing instructions (region "system").',
    params: {
      region: { description: 'which region', enum: REGIONS },
      key: { description: 'entry name, e.g. the tool name' },
      value: {
        description:
          'the entry; omit it to remove the key. For tools: {description, params, tools, body}',
        kind: 'object',
        optional: true,
      },
    },
  },
  {
    name: 'put',
    description:
      "Put a peripheral file's bytes on the tape as a data block — they move without passing through you. Your own text needs no put: it is already on the tape; ref names it.",
    params: {
      file: { description: 'the peripheral file path to store' },
      name: { description: 'a durable name to bind to the stored block', optional: true },
      media: { description: 'media type, e.g. text/markdown or image/png', optional: true },
    },
  },
  {
    name: 'export',
    description: "Write a block's bytes from the tape to a peripheral file.",
    params: {
      addr: { description: 'a durable name or a block hash' },
      file: { description: 'the peripheral file path to write to' },
    },
  },
  {
    name: 'spawn',
    description:
      'Start a mounted agent in the background and return at once. The job runs on its own named branch — read(name) watches it live — and when it finishes, its reply arrives as a message and wakes this line. Prompt bodies only: code runs synchronously.',
    params: {
      tool: { description: 'the mounted tool to run — a prompt body' },
      args: { description: 'optional: the arguments object for the tool', kind: 'object', optional: true },
      name: {
        description: 'optional: a durable name for the job; defaults to the tool at this call site',
        optional: true,
      },
      deliver: {
        description:
          'optional: "main" (default) delivers the reply and wakes you; "none" runs silent — read it by name; an existing line name delivers onto that line, for its observers',
        optional: true,
      },
    },
  },
]

const GATE_NAMES: ReadonlySet<string> = new Set(GATES.map((g) => g.name))

// Descriptors are written by a model, so their shape is a convention, not a
// guarantee. Read them charitably: a malformed field means "absent".
const fields = (v: unknown): Record<string, string> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v as object).map(([k, d]) => [k, String(d)]))
    : {}

/**
 * A mounted descriptor rendered as a neutral tool declaration. Optionality
 * is a convention read from the text, not a schema field: a param whose
 * description starts with "optional" may be omitted by the caller.
 */
const decl = (name: string, d: Descriptor): ToolDecl => ({
  name,
  description: String(d.description ?? ''),
  params: Object.fromEntries(
    Object.entries(fields(d.params)).map(([p, description]) => [
      p,
      {
        description,
        ...(description.trim().toLowerCase().startsWith('optional') ? { optional: true } : {}),
      },
    ]),
  ),
})

/**
 * What a step may call: its gates and its descriptor table. Declared and
 * dispatched from one set — what the model sees named is exactly what
 * resolves, at the view and at the call alike.
 */
type Table = { gates: ToolDecl[]; tools: Record<string, Descriptor> }

export type MachineDeps = {
  tape: Tape
  blobs: BlobStore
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
  /** Bytes beside the tape; data blocks reference into it. */
  readonly blobs: BlobStore
  private readonly model: Model
  private readonly peripheral: Peripheral
  private readonly redact: Redactor
  private readonly trace: Trace
  private readonly budgets: Budgets
  /** Data blocks read this turn: read IS the act of refocusing the eye. */
  private readonly focus = new Set<Hash>()
  /**
   * The newest main-line block the machine's latest turn had in view — set
   * at every view build, so when a turn ends it names exactly what that
   * turn saw. The reactive law reads it: a wake over a line already seen is
   * a no-op, and input past `saw` is what earns another turn. Coverage is
   * a fact the machine states, never something the outside re-derives.
   */
  saw?: Hash
  /** Detached jobs alive in this process, by name; their branches outlive them on the tape. */
  private readonly live = new Map<string, { branch: Branch; run: Promise<void> }>()
  /** Job replies awaiting the mailbox flush onto main. */
  private readonly jobInbox: Array<{ text: string; by: string; from: Hash }> = []
  private flushQueued = false
  /**
   * The mailbox: turns and deliveries on the machine's line run one at a
   * time, in arrival order — the kernel's guarantee about ref advancement
   * (§10, §14): serialize, never race. Steps are too expensive to retry.
   */
  private chain: Promise<unknown> = Promise.resolve()

  constructor(deps: MachineDeps) {
    this.tape = deps.tape
    this.blobs = deps.blobs
    this.model = deps.model
    this.peripheral = deps.peripheral
    this.redact = deps.redact ?? ((t) => t)
    this.trace = deps.trace ?? {}
    this.budgets = { ...BUDGETS, ...deps.budgets }
    // Resume where main stood — from the ref table; a fresh tape starts empty.
    this.main = new Branch(deps.tape, deps.tape.refs.get('main'), 'main')

    // Step provenance (§2): which model acts is machine configuration —
    // recorded on the tape when it changes, never per block. A block's
    // provenance is the nearest config/model entry up its chain; the image
    // ignores the region, the tape remembers it.
    const cfg = { id: deps.model.id, ...(deps.model.config ?? {}) }
    let prior: unknown
    for (const b of this.tape.chain(this.main.tip)) {
      if (b.type === 'mount' && b.payload?.region === 'config' && b.payload?.key === 'model') {
        prior = b.payload.value
        break
      }
    }
    if (JSON.stringify(prior) !== JSON.stringify(cfg))
      this.main.append('mount', { region: 'config', key: 'model', value: cfg }, 'kernel')
  }

  /** Runs work in the mailbox: after everything queued so far, failures contained. */
  private queued<T>(work: () => Promise<T>): Promise<T> {
    const p = this.chain.then(work, work)
    this.chain = p.then(
      () => undefined,
      () => undefined,
    )
    return p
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
   * The turn body. The image is refolded every step — a tool mounted this
   * turn is callable on the very next step.
   */
  private async turnRaw(by: string, branch: Branch): Promise<string> {
    this.focus.clear()
    const table = (at?: Hash) => ({
      gates: GATES,
      tools: foldImage(this.tape, at ?? branch.tip).tools,
    })
    try {
      return await this.loop(
        branch,
        by,
        this.budgets.turnSteps,
        0,
        () => {
          if (branch === this.main) this.saw = branch.tip
          const img = foldImage(this.tape, branch.tip)
          return {
            system: [...img.system.values()].join('\n\n'),
            tools: [
              ...GATES,
              ...Object.entries(img.tools)
                .filter(([, d]) => visibleTo(d, 'model'))
                .map(([n, d]) => decl(n, d)),
            ],
            transcript: this.sight(transcript(this.tape, branch.tip, by, this.budgets)),
          }
        },
        table,
      )
    } catch (e: any) {
      // A turn that dies leaves its trace: the abort is a block, not a lost
      // return value — the tape is the only output channel there is (§7).
      const message = e instanceof Fault ? e.message : this.redact(String(e?.message ?? e))
      branch.append('user', `fault: ${message}`, 'kernel')
      if (e instanceof Fault) return `fault: ${message}`
      throw e
    }
  }

  /**
   * A screen event calls a tool: the periphery's DMA into dispatch — no model
   * step runs. Admitted only for tools whose visibility includes "surface";
   * gates are never surface-callable. The call and its result land on the
   * main line like any other (screen.md §3).
   */
  async invoke(name: string, args: Record<string, unknown>): Promise<string> {
    const table = (at?: Hash) => ({
      gates: [],
      tools: foldImage(this.tape, at ?? this.main.tip).tools,
    })
    const call: Call = {
      id: `srf_${this.tape.blocks.length.toString(36)}`,
      tool: name,
      args: JSON.stringify(args ?? {}),
    }
    return this.queued(() => this.dispatch(call, this.main, 'port', 0, table, 'surface'))
  }

  /**
   * Sight: materialize the newest data blocks of the window as bytes, for
   * the modalities the model declares. The tape carries the address; the
   * step carries the pixels — memory only, never a second copy on the tape.
   * Modality is capability, not policy: an unsupported or over-budget block
   * stays a text head, exactly what a text-only model sees.
   */
  private sight(items: TranscriptItem[]): TranscriptItem[] {
    const supports = this.model.modalities ?? []
    if (!supports.length) return items
    let left = this.budgets.mediaItems
    // Bytes the model asked for (read) outrank bytes that merely scrolled
    // by — a reread data block re-enters the eye even from far off-window.
    const seen = new Set<string>()
    for (const hash of [...this.focus].reverse()) {
      if (left <= 0) break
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
      if (!bytes) continue
      seen.add(blob)
      items.push({
        kind: 'data',
        text: `[${hash} data by ${b.by}] ${size ?? '?'} bytes (${media})${name ? ` ${name}` : ''} — reread, in view`,
        media,
        blob,
        bytes,
      })
      left--
    }
    for (let i = items.length - 1; i >= 0 && left > 0; i--) {
      const it = items[i]!
      if (it.kind !== 'data' || !it.media || !it.blob || it.bytes) continue
      if (seen.has(it.blob) || !supports.some((p) => it.media!.startsWith(p))) continue
      const bytes = this.blobs.load(it.blob)
      if (bytes) {
        items[i] = { ...it, bytes }
        left--
      }
    }
    return items
  }

  /** The step loop shared by turns and called tools; only the view differs. */
  private async loop(
    branch: Branch,
    owner: string,
    steps: number,
    depth: number,
    view: () => StepInput,
    table: (at?: Hash) => Table,
  ): Promise<string> {
    for (let i = 0; i < steps; i++) {
      const input = view()
      this.trace.step?.(i + 1, input)
      const { text, calls } = await this.model.complete(input)

      if (text.trim()) branch.append('assistant', text.trim(), owner)
      if (!calls.length) return text || '(empty)'

      // Gates are ordered acts on the machine: they run before the batch
      // fans out, in emission order among themselves (§6). Tool calls then
      // fan out: each branches, runs concurrently, and merges back as it
      // completes.
      for (const c of calls) {
        if (GATE_NAMES.has(c.tool)) await this.dispatch(c, branch, owner, depth, table)
      }
      await Promise.all(
        calls
          .filter((c) => !GATE_NAMES.has(c.tool))
          .map((c) => this.dispatch(c, branch, owner, depth, table)),
      )
    }
    return fault('step budget exceeded')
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
      if (call.tool === 'spawn' && t.gates.some((g) => g.name === 'spawn')) {
        out = this.spawn(args, caller, by, site.hash, t)
      } else if (t.gates.some((g) => g.name === call.tool)) {
        out = await this.gate(call.tool, args, caller, by)
      } else if (depth >= this.budgets.depth) {
        fault('call nesting too deep')
      } else {
        const d = t.tools[call.tool]
        const body = d && bodyOf(d)
        if (!d) {
          fault(
            `no tool named "${call.tool}". Callable here: ${
              [...t.gates.map((g) => g.name), ...Object.keys(t.tools)].join(', ') || '(none)'
            }`,
          )
        } else if (!visibleTo(d, origin)) {
          fault(
            origin === 'model'
              ? `tool "${call.tool}" answers screen events only — its visibility does not include "model"`
              : `tool "${call.tool}" is not surface-callable — a screen event may call only tools whose visibility includes "surface"`,
          )
        } else if (!body) {
          fault(
            `tool "${call.tool}" has no body — its descriptor is malformed; mount it again with a "body" field`,
          )
        } else if (body.startsWith('#!')) {
          // A code body runs on the peripheral computer: no steps of its own,
          // nothing to merge — the result is a plain block on the caller's
          // line. Foreign text; it passes the redactor before the tape.
          out = this.redact(await this.peripheral.run(call.tool, body, args))
        } else {
          callee = caller.fork(site.hash)
          out = await this.runPrompt(call.tool, d, body, args, callee, site.hash, t.tools, by, depth)
        }
      }
    } catch (e: any) {
      isFault = true
      out = `fault: ${e instanceof Fault ? e.message : this.redact(String(e?.message ?? e))}`
      // A callee that died mid-flight did not die in vain: its branch is on
      // the tape, and the fault says where — or the work would be findable
      // only by someone who already knows the merge topology.
      if (callee?.tip)
        out += ` — the callee's work so far survives on its branch: read("${callee.tip}", {depth: 30}) walks it newest-first`
    }

    const payload: Record<string, unknown> = { id: call.id, name: call.tool, output: out }
    if (isFault) payload.fault = true
    callee?.tip
      ? caller.merge('result', payload, by, callee.tip)
      : caller.append('result', payload, by)
    this.trace.result?.(depth, out)
    return out
  }

  /** A prompt body runs on the language processor, on its own branch. */
  private runPrompt(
    name: string,
    d: Descriptor,
    body: string,
    args: Record<string, unknown>,
    callee: Branch,
    site: Hash,
    callerTools: Record<string, Descriptor>,
    by: string,
    depth: number,
  ): Promise<string> {
    callee.append('user', stringify(args), by) // the args block seeding the branch

    // The callee's table — the LDT switch (§6): the tools its descriptor
    // grants, resolved against the caller's table at the call site, plus
    // whatever the callee itself mounts on its own branch — gates included,
    // by listing them. Declared and callable are one set; the caller's wider
    // image stays readable through the tape, never callable.
    const grants = toolsOf(d)
    const gates = GATES.filter((g) => grants.includes(g.name))
    const granted: Record<string, Descriptor> = {}
    for (const t of grants) if (callerTools[t]) granted[t] = callerTools[t]!
    const table = (at?: Hash) => ({
      gates,
      tools: foldImage(this.tape, at ?? callee.tip, site, { system: new Map(), tools: { ...granted } })
        .tools,
    })

    return this.loop(
      callee,
      name,
      this.budgets.toolSteps,
      depth + 1,
      () => {
        const t = table(callee.tip)
        return {
          system: `${substitute(body, args)}\n\n${CALL_PROTOCOL}`,
          tools: [
            ...t.gates,
            ...Object.entries(t.tools)
              .filter(([, dd]) => visibleTo(dd, 'model'))
              .map(([n, dd]) => decl(n, dd)),
          ],
          // Isolated view: the walk stops at the call site, so the callee sees
          // args and its own steps — not the caller's context. A policy, not
          // architecture (§6 of the concept).
          transcript: this.sight(transcript(this.tape, callee.tip, name, this.budgets, site)),
        }
      },
      table,
    )
  }

  // ── the sixth gate: spawn — the detached call ──────────────────────────────

  /**
   * The detached call (§6): fork at the site, seed the args, bind the name,
   * and step the callee in the background — the call that returns a name
   * instead of a result. Resolution and grants are the caller's own table,
   * so spawning amplifies no authority; the reply arrives later through the
   * mailbox as a message from the job.
   */
  private spawn(
    args: Record<string, unknown>,
    caller: Branch,
    by: string,
    site: Hash,
    t: Table,
  ): string {
    const toolName = String(args.tool ?? '')
    const d = t.tools[toolName]
    const body = d && bodyOf(d)
    if (!d)
      fault(
        `no tool named "${toolName}" to spawn. Spawnable here: ${Object.keys(t.tools).join(', ') || '(none)'}`,
      )
    if (!body) fault(`tool "${toolName}" has no body — mount it again with a "body" field`)
    if (body.startsWith('#!'))
      fault(
        `"${toolName}" is a code body — it has no steps to detach (§6). Call it directly, or background it on the peripheral itself.`,
      )
    if (this.live.size >= this.budgets.jobs)
      fault(`the job table is full (${this.live.size} running) — wait for a reply, or spawn less at once`)
    const name =
      typeof args.name === 'string' && args.name ? args.name : `${toolName}@${site.slice(0, 12)}`
    if (this.tape.refs.has(name)) fault(`"${name}" is already bound — pick a fresh job name`)
    const deliver =
      args.deliver == null || args.deliver === 'main'
        ? 'main'
        : args.deliver === 'none'
          ? null
          : this.tape.refs.has(String(args.deliver))
            ? String(args.deliver)
            : fault(
                `deliver must be "main", "none", or an existing line name — nothing is named "${args.deliver}"`,
              )
    const raw = typeof args.args === 'string' ? tryParse(args.args) : args.args
    const jobArgs =
      raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}

    // Creating the branch is ref; initiating its steps is this gate's act.
    const branch = new Branch(this.tape, site, name)
    caller.append('ref', { name, at: site }, by)
    const run = this.runJob(name, d, body, jobArgs, branch, site, t.tools, by, deliver)
    this.live.set(name, { branch, run })
    return `spawned "${name}" — ${toolName} runs detached; read("${name}", {depth: 30}) watches it${
      deliver === 'main'
        ? '; its reply will arrive as a message and wake this line'
        : deliver
          ? `; its reply will land on "${deliver}"`
          : '; it delivers nowhere — read it by name when you need it'
    }`
  }

  /** A job's life: the callee loop, then delivery — never a thrown escape. */
  private async runJob(
    name: string,
    d: Descriptor,
    body: string,
    args: Record<string, unknown>,
    branch: Branch,
    site: Hash,
    callerTools: Record<string, Descriptor>,
    by: string,
    deliver: string | null,
  ): Promise<void> {
    let out: string
    let died = false
    try {
      out = await this.runPrompt(name, d, body, args, branch, site, callerTools, by, 0)
    } catch (e: any) {
      died = true
      out = `fault: ${e instanceof Fault ? e.message : this.redact(String(e?.message ?? e))}`
    }
    this.live.delete(name)
    if (deliver === null) return
    if (deliver !== 'main') {
      // Delivery to a named line: the reply merges there as a message from
      // the job, and the line's observers materialize it (§7 — output is
      // reading). No model turn wakes; only main has a stepper to wake.
      new Branch(this.tape, this.tape.refs.get(deliver), deliver).merge(
        'user',
        `[job ${name} ${died ? 'fault' : 'done'}] ${out}`,
        name,
        branch.tip!,
      )
      return
    }
    this.jobInbox.push({
      text: `[job ${name} ${died ? 'fault' : 'done'}] ${out}`,
      by: name,
      from: branch.tip!,
    })
    if (this.flushQueued) return
    this.flushQueued = true
    // One flush merges every pending reply, then a single turn wakes the
    // owner with all of them in view — a hundred completions, few turns.
    void this.queued(async () => {
      this.flushQueued = false
      for (const m of this.jobInbox.splice(0)) this.main.merge('user', m.text, m.by, m.from)
      await this.turnRaw('berry', this.main)
    }).catch(() => {}) // a wake that dies has left its fault block on the line
  }

  /** Quiescence: resolves when no job runs and the mailbox is drained. */
  async settled(): Promise<void> {
    while (this.live.size || this.jobInbox.length || this.flushQueued) {
      await Promise.all([...this.live.values()].map((j) => j.run))
      await this.chain
    }
    await this.chain
  }

  // ── gates ──────────────────────────────────────────────────────────────────

  private async gate(name: string, args: any, branch: Branch, by: string): Promise<string> {
    if (name === 'mount') {
      if (!(REGIONS as readonly string[]).includes(String(args.region)))
        fault(
          `no region "${args.region}" — the image has regions ${REGIONS.map((r) => `"${r}"`).join(', ')}`,
        )
      if (typeof args.key !== 'string' || !args.key) fault('mount needs "key" — the entry name')
      const raw = typeof args.value === 'string' ? tryParse(args.value) : (args.value ?? null)
      // Providers force "value" to be an object, so a model that means null
      // can only say {} — read the empty object as the removal it intends.
      const value =
        raw && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).length === 0
          ? null
          : raw
      // A tools entry the image cannot read must not exist: the act gate is
      // where the illegal state dies, not the dispatch that trips over it.
      if (
        args.region === 'tools' &&
        value !== null &&
        (typeof value !== 'object' || Array.isArray(value))
      )
        fault(
          `a tools entry must be a JSON object descriptor ({description, params, tools, body}) — got ${
            typeof value === 'string' ? 'a string that does not parse as JSON (check for unescaped newlines or quotes in the body)' : `${typeof value}`
          }. Pass "value" as an object.`,
        )
      const b = branch.append('mount', { region: args.region, key: args.key, value }, by)
      return value === null
        ? `unmounted ${args.region}/${args.key}`
        : `mounted ${args.region}/${args.key} → ${b.hash}`
    }

    if (name === 'ref') {
      if (typeof args.name !== 'string' || !args.name)
        fault('ref needs "name" — the durable name to bind')
      let at: Hash | undefined
      if (args.at != null && String(args.at) !== '') {
        // An explicit target that does not resolve is a mistake to surface,
        // never something to paper over with a guess.
        at = this.resolve(String(args.at), branch.tip)
        if (!at)
          fault(
            `nothing named "${args.at}" — pass a durable name, a mounted key, or a block hash; omit "at" to name the newest block you produced`,
          )
      } else {
        // The intent of a bare ref is "name what I just produced" — and the
        // artifact is a data block when it was just put, not the message
        // announcing it. Content blocks only: calls and results are the
        // calling convention's plumbing, never the referent.
        for (const b of this.tape.chain(branch.tip)) {
          if ((b.type === 'assistant' || b.type === 'data') && b.by === by) {
            at = b.hash
            break
          }
        }
        at ??= branch.tip
        if (!at) fault('nothing to name yet')
      }
      branch.append('ref', { name: args.name, at }, by)
      return `${args.name} → ${at}`
    }

    if (name === 'read') {
      const hash = this.resolve(String(args.addr ?? ''), branch.tip)
      if (hash && this.tape.get(hash)?.type === 'data') this.focus.add(hash)
      if (!hash) {
        // A gate is callable but is not tape content — say so, or the model
        // concludes the gate does not exist at all.
        if (GATE_NAMES.has(String(args.addr)))
          fault(
            `"${args.addr}" is a gate — part of the machine, not tape content. It is always callable; there is nothing to read.`,
          )
        const img = foldImage(this.tape, branch.tip)
        fault(
          `nothing named "${args.addr}". Known names: ${
            [...this.tape.refs.keys(), ...Object.keys(img.tools)].join(', ') || '(none)'
          }. The gates (${[...GATE_NAMES].join(', ')}) are always callable.`,
        )
      }
      const out: string[] = []
      const depth = Math.max(0, Number(args.depth ?? 0))
      let i = 0
      for (const b of this.tape.chain(hash)) {
        if (i++ > depth) break
        out.push(
          b.type === 'data'
            ? this.showData(b)
            : `[${b.hash} ${b.type} by ${b.by}]\n${stringify(b.payload)}`,
        )
      }
      // Paged: a read's result must itself fit the window clip, or reading a
      // long block would only mint another long block to clip — wrappers all
      // the way down. The page size leaves room for the frame around it.
      const whole = out.join('\n\n')
      const from = Math.max(0, Number(args.from ?? 0))
      const page = Math.max(1, this.budgets.block - 200)
      const slice = whole.slice(from, from + page)
      return from + page < whole.length
        ? `${slice}\n… [${whole.length - from - page} chars left — read("${args.addr}", {from: ${from + page}}) continues]`
        : slice || '(empty)'
    }

    // put/export: the machine's DMA — bytes cross between the peripheral and
    // the tape without passing through a model's context. The tape block
    // carries only a reference; the bytes live in the blob store beside it.

    if (name === 'put') {
      if (typeof args.file !== 'string' || !args.file)
        fault('put needs "file" — a peripheral path. Your own text is already on the tape; ref names it.')
      const loaded = await this.peripheral.load(args.file)
      const { blob, size } = this.blobs.save(loaded.data)
      const media = typeof args.media === 'string' && args.media ? args.media : loaded.media
      const payload: Record<string, unknown> = { blob, size }
      if (media) payload.media = media
      payload.name = String(args.file).split('/').pop()
      const b = branch.append('data', payload, by)
      if (typeof args.name === 'string' && args.name) {
        branch.append('ref', { name: args.name, at: b.hash }, by)
        return `put ${size} bytes → ${b.hash} (named ${args.name})`
      }
      return `put ${size} bytes → ${b.hash}`
    }

    if (name === 'export') {
      const hash = this.resolve(String(args.addr ?? ''), branch.tip)
      if (!hash) fault(`nothing named "${args.addr}"`)
      if (typeof args.file !== 'string' || !args.file)
        fault('export needs "file" — a peripheral path to write to. To look at content, use read.')
      const b = this.tape.get(hash)!
      const data =
        b.type === 'data'
          ? this.blobs.load(String(b.payload?.blob ?? ''))
          : toBase64(utf8Encode(stringify(b.payload)))
      if (data === undefined) fault(`blob of ${b.hash} is missing from the blob store`)
      return `wrote ${await this.peripheral.store(args.file, data)} bytes → ${args.file}`
    }

    return fault(`unknown gate ${name}`)
  }

  /** Data blocks hold a reference; read shows the text behind it, or the size. */
  private showData(b: Block): string {
    const { blob, size, media } = b.payload as { blob?: string; size?: number; media?: string }
    const head = `[${b.hash} data by ${b.by}] ${size ?? '?'} bytes${media ? ` (${media})` : ''}`
    const data = this.blobs.load(String(blob ?? ''))
    if (data === undefined) return `${head} — blob missing`
    const text = utf8Decode(fromBase64(data))
    // Blob bytes are stored bit-exact, but decoded text is about to become
    // a block — the one core path where foreign text enters the tape.
    return text !== null
      ? `${head}\n${clip(this.redact(text), b.hash, this.budgets.block)}`
      : `${head} — binary; export(addr, file) writes it to the peripheral`
  }

  /**
   * An address is a durable name, the key of something mounted on this line,
   * or a block hash. Mounted keys resolve along the branch's own first-parent
   * chain — nearest first, local shadows global (§6); a key whose nearest
   * mount is a revocation is absent, though its blocks stay reachable by hash.
   */
  private resolve(addr: string, tip: Hash | undefined): Hash | undefined {
    if (!addr) return undefined
    const named = this.tape.refs.get(addr)
    if (named) return named
    for (const b of this.tape.chain(tip)) {
      if (b.type === 'mount' && b.payload?.key === addr)
        return b.payload?.value != null ? b.hash : undefined
    }
    return this.tape.get(addr)?.hash
  }
}
