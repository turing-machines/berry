import type { Hash } from './block.ts'
import { Fault, fault } from './fault.ts'
import { binding, code, foldImage, imageAt, resolve, type Entry, type Table } from './image.ts'
import type { Peripheral, Redactor } from './ports.ts'
import { Branch, type Tape } from './tape.ts'
import { spoken, stringify, tryParse, type Budgets } from './view.ts'

/**
 * The run lifecycle: how a detached call lives, delivers, and survives a
 * crash. This module hides ONE decision — everything between sys_spawn's
 * ack and the closing ref: the birth (register before birth ref), the
 * work, the delivery (a quoting envelope carrying the run's health), the
 * inbox flush that wakes the owner, the closing act, and resumption from
 * the register file. Invariant: never a lost reply, never a thrown escape
 * — a crash leaves a debt the next start's resume() pays.
 */

export type RunDeps = {
  tape: Tape
  /** The owner's line — deliveries merge here when no other line is named. */
  main: Branch
  budgets: Budgets
  peripheral: Peripheral
  redact: Redactor
  /**
   * Prose steps on the run's own line — the calling convention, inverted:
   * the machine passes its step in, the lifecycle never imports it back.
   * The grace policy for detached runs rides inside this callback.
   */
  step(
    name: string,
    entry: Entry,
    img: { text: string; tools: Record<string, Entry> },
    args: Record<string, unknown>,
    branch: Branch,
    site: Hash,
    by: string,
  ): Promise<string>
  /** The mailbox — deliveries to main serialize with turns. */
  queued<T>(work: () => Promise<T>): Promise<T>
  /** One turn of the owner over main — the wake after a flush. */
  turn(): Promise<unknown>
}

export class Runs {
  /** Detached jobs alive in this process, by name; their branches outlive them on the tape. */
  private readonly live = new Map<string, { branch: Branch; run: Promise<void> }>()
  /** Job replies awaiting the mailbox flush onto main. */
  private readonly inbox: Array<{ payload: unknown; by: string; from: Hash }> = []
  private flushQueued = false
  private readonly d: RunDeps

  constructor(d: RunDeps) {
    this.d = d
  }

  /** Names of detached jobs alive in this process — the operator's guard. */
  get jobs(): string[] {
    return [...this.live.keys()]
  }

  /** True while any run lives or a delivery still waits for its flush. */
  get pending(): boolean {
    return this.live.size > 0 || this.inbox.length > 0 || this.flushQueued
  }

  /** Every live run's promise — quiescence waits on these. */
  all(): Promise<unknown> {
    return Promise.all([...this.live.values()].map((j) => j.run))
  }

  /**
   * The detached call (§6): fork at the site, seed the args, bind the name,
   * and step the callee in the background — the call that returns a name
   * instead of a result. Resolution runs against the caller's own table
   * and refs, so spawning amplifies no authority; the reply arrives later
   * through the mailbox as a message from the job.
   */
  spawn(
    args: Record<string, unknown>,
    caller: Branch,
    by: string,
    site: Hash,
    t: Table,
  ): string {
    const { tape, budgets } = this.d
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
    // run's birth certificate.
    const seal = entry?.from ?? binding(tape, addr, site)
    const img = imageAt(tape, at, seal ?? at)
    if (!img.text) fault(`the text at "${given}" is empty — nothing to run`)
    const script = code(img.text)
    if (this.live.size >= budgets.jobs)
      fault(`the job table is full (${this.live.size} running) — wait for a reply, or spawn less at once`)
    // Naming reads the caller's INTENT, never faults on a taken name:
    // models reuse memorable names, and a refusal whose recovery is
    // mechanical (add a suffix) is a refusal the machine absorbs. A taken
    // name is qualified with the site — always fresh — and the ack states
    // the name that stands.
    const asked = typeof args.name === 'string' && args.name ? args.name : `${given}@${site.slice(0, 12)}`
    const name =
      tape.heads.has(asked) || tape.names.has(asked)
        ? `${asked}@${site.slice(0, 12)}`
        : asked
    const deliver =
      args.deliver == null || args.deliver === 'main'
        ? 'main'
        : args.deliver === 'none'
          ? null
          : tape.heads.has(String(args.deliver))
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
    const branch = new Branch(tape, site, name)
    tape.setRun(name, site)
    caller.append('ref', { name, at: site }, by)
    const work = this.work({ name, given, entry, addr, seal, img, script, jobArgs, branch, site, by })
    const run = this.job(name, work, branch, deliver, site)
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
    const { tape } = this.d
    const resumed: string[] = []
    for (const [name, site] of [...tape.runs]) {
      if (this.live.has(name)) continue
      const call = tape.get(site)
      const head = tape.heads.get(name)
      if (!call || !head) {
        tape.dropRun(name)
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
            : tape.heads.has(String(a.deliver))
              ? String(a.deliver)
              : 'main'
      // The same derivation the spawn ran: the table at the site, the seal
      // at the binding before it — the run re-equips exactly as it was born.
      const t = foldImage(tape, site).tools
      const entry = t[given]
      const addr = String(entry?.at ?? given)
      const at = resolve(tape, addr, site)
      const seal = entry?.from ?? binding(tape, addr, site)
      const img = at ? imageAt(tape, at, seal ?? at) : { text: '', tools: {} }
      const branch = new Branch(tape, head, name)
      const headBlock = tape.get(head)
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
            ? this.work({ name, given, entry, addr, seal, img, script: code(img.text), jobArgs, branch, site, by: call.by })
            : async (): Promise<string> =>
                fault(`the text of "${given}" is gone — nothing left to resume`)
      const run = this.job(name, work, branch, deliver, site)
      this.live.set(name, { branch, run })
      resumed.push(name)
    }
    return resumed
  }

  /** The work of a run — the one closure spawn and resume share: code runs
   * once on the peripheral, prose steps on the run's own line. */
  private work(run: {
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
          const out = this.d.redact(await this.d.peripheral.run(name, script, jobArgs))
          branch.append('result', { id: name, name: given, output: out }, name)
          return out
        }
      : () =>
          // The fixpoint carries the same address and seal: a job calling
          // its own name re-equips exactly as it was born.
          this.d.step(
            name,
            entry ?? { value: null, at: addr, ...(seal ? { from: seal } : {}) },
            img,
            jobArgs,
            branch,
            site,
            by,
          )
  }

  /** A job's life: the work, then delivery — never a thrown escape. */
  private async job(
    name: string,
    work: () => Promise<string>,
    branch: Branch,
    deliver: string | null,
    site: Hash,
  ): Promise<void> {
    const { tape } = this.d
    let out: string
    let died = false
    try {
      out = await work()
    } catch (e: any) {
      died = true
      out = `fault: ${e instanceof Fault ? e.message : this.d.redact(String(e?.message ?? e))}`
    }
    this.live.delete(name)
    try {
      // A target line that closed while the run worked cannot receive —
      // the reply falls back to main: never a lost reply.
      if (deliver !== null && deliver !== 'main' && !tape.heads.has(deliver)) deliver = 'main'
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
      for (const b of tape.chain(branch.tip)) {
        if (b.hash === site) break
        if (b.type === 'call') made++
        if (b.type === 'result' && b.payload?.fault === true) faulted++
        if (!died && replyAt === undefined && spoken(tape, b.hash) === out) replyAt = b.hash
      }
      const quotedAt = replyAt ?? branch.tip!
      if (deliver === null) {
        // Nothing owed: the run's register clears with the work itself,
        // and the finished line closes.
        tape.dropRun(name)
        this.close(name, quotedAt)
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
        new Branch(tape, tape.heads.get(deliver), deliver).merge('user', reply, name, quotedAt)
        tape.dropRun(name)
        this.close(name, quotedAt)
        return
      }
      this.inbox.push({ payload: reply, by: name, from: quotedAt })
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
    void this.d
      .queued(async () => {
        this.flushQueued = false
        for (const m of this.inbox.splice(0)) {
          this.d.main.merge('user', m.payload, m.by, m.from)
          tape.dropRun(m.by)
          this.close(m.by, m.from)
        }
        await this.d.turn()
      })
      .catch(() => {}) // a wake that dies has left its fault block on the line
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
  private close(name: string, tip: Hash): void {
    const { tape } = this.d
    try {
      new Branch(tape, tape.heads.get(name) ?? tip, name).append('ref', { name, at: tip }, name)
      tape.dropHead(name)
    } catch {
      // A refused closing write leaves the head standing — stale state,
      // never lost content; the line still reads by its head.
    }
  }
}
