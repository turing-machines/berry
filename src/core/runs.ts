import type { Hash } from './block.ts'
import { Fault, fault } from './fault.ts'
import { binding, code, foldImage, imageAt, resolve } from './image.ts'
import type { Peripheral, Redactor } from './ports.ts'
import { Branch, type Tape } from './tape.ts'
import { stringify, tryParse, type Budgets } from './view.ts'

/**
 * The job lifecycle: how a spawned CODE text lives, delivers, and survives
 * a crash. A job is a peripheral run on a named branch — no steps of its
 * own, one result block, one delivery. This module hides ONE decision —
 * everything between the spawn's ack and the closing ref: the birth
 * (register before birth ref), the run, the delivery envelope, the closing
 * act, and resumption from the run table. Invariant: never a lost reply,
 * never a thrown escape — a crash leaves a debt the next start's resume()
 * pays. (Prose spawns are AGENTS — the machine's own concept, not a job:
 * their debt is unseen input past their eye, and no table holds them.)
 */

export type RunDeps = {
  tape: Tape
  budgets: Budgets
  peripheral: Peripheral
  redact: Redactor
  /** Where a run's site says its replies land: a living line's name, or null for silence. */
  route(site: Hash): string | null
  /** Land a delivery: merge the envelope onto the target line and wake it. */
  land(target: string | null, payload: unknown, by: string, from: Hash): void
}

export class Runs {
  /** Jobs alive in this process, by name; their branches outlive them on the tape. */
  private readonly live = new Map<string, { branch: Branch; run: Promise<void> }>()
  private readonly d: RunDeps

  constructor(d: RunDeps) {
    this.d = d
  }

  /** Names of jobs alive in this process — the operator's guard. */
  get jobs(): string[] {
    return [...this.live.keys()]
  }

  /** True while any job still runs. */
  get pending(): boolean {
    return this.live.size > 0
  }

  /** Every live job's promise — quiescence waits on these. */
  all(): Promise<unknown> {
    return Promise.all([...this.live.values()].map((j) => j.run))
  }

  /** Room for one more job — checked by spawn before any register is touched. */
  admit(): void {
    if (this.live.size >= this.d.budgets.jobs)
      fault(`the job table is full (${this.live.size} running) — wait for a reply, or spawn less at once`)
  }

  /**
   * Launch a job: the register is written BEFORE the birth ref — a crash
   * between the two leaves a resumable job whose name the head still
   * resolves; the reverse order would leave a named job no restart ever
   * pays. The branch forks at the site; the args seed it once, at birth.
   */
  launch(r: {
    name: string
    given: string
    script: string
    jobArgs: Record<string, unknown>
    caller: Branch
    site: Hash
    by: string
  }): void {
    const branch = new Branch(this.d.tape, r.site, r.name)
    this.d.tape.setRun(r.name, r.site)
    r.caller.append('ref', { name: r.name, at: r.site }, r.by)
    this.start(r.name, r.given, r.script, r.jobArgs, branch, r.site, r.by)
  }

  /**
   * Re-run the jobs the register file still holds — work a crash cut
   * short. The site block names the address and the arguments; a job that
   * finished before the crash (its result is the head of its line)
   * delivers without touching the peripheral twice. At least once, never a
   * lost reply. The operator calls this once at start; a job already alive
   * in this process is skipped.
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
      // The same derivation the spawn ran: the table at the site, the seal
      // at the binding before it — the job re-runs exactly what it was born to.
      const t = foldImage(tape, site).tools
      const entry = t[given]
      const addr = String(entry?.at ?? given)
      const at = resolve(tape, addr, site)
      const seal = entry?.from ?? binding(tape, addr, site)
      const img = at ? imageAt(tape, at, seal ?? at) : { text: '', tools: {} }
      const script = img.text ? code(img.text) : undefined
      const branch = new Branch(tape, head, name)
      const headBlock = tape.get(head)
      // Finished means the JOB's own completion: a result whose id IS the
      // job's name — never some other block a crash left at the tip.
      const finished =
        headBlock?.type === 'result' &&
        headBlock.by === name &&
        (headBlock.payload as { id?: unknown })?.id === name
          ? String((headBlock.payload as { output?: unknown })?.output ?? '')
          : undefined
      if (finished !== undefined) {
        this.finish(name, site, branch, finished, false)
      } else if (!script) {
        this.finish(name, site, branch, `fault: the text of "${given}" is gone or is not code — nothing left to re-run`, true)
      } else {
        this.start(name, given, script, jobArgs, branch, site, call.by)
      }
      resumed.push(name)
    }
    return resumed
  }

  /** The run itself: seed once, run on the peripheral, land the result block. */
  private start(
    name: string,
    given: string,
    script: string,
    jobArgs: Record<string, unknown>,
    branch: Branch,
    site: Hash,
    by: string,
  ): void {
    const run = (async () => {
      let out: string
      let died = false
      try {
        if (branch.tip === site) branch.append('user', stringify(jobArgs), by)
        out = this.d.redact(await this.d.peripheral.run(name, script, jobArgs))
        branch.append('result', { id: name, name: given, output: out }, name)
      } catch (e: any) {
        died = true
        out = `fault: ${e instanceof Fault ? e.message : this.d.redact(String(e?.message ?? e))}`
      }
      this.live.delete(name)
      this.finish(name, site, branch, out, died)
    })()
    this.live.set(name, { branch, run })
  }

  /**
   * The delivery, at the act: the envelope merges onto the route's line
   * (the wake schedules the catching-up), the register clears only once it
   * is ON the tape, the line closes — never a thrown escape: a delivery
   * the store refused leaves the debt standing, and the next start's
   * resume() pays it. A silent route owes nothing: the register clears
   * with the work itself.
   */
  private finish(name: string, site: Hash, branch: Branch, out: string, died: boolean): void {
    const { tape } = this.d
    try {
      const target = this.d.route(site)
      const from = branch.tip ?? site
      if (target !== null) {
        // The delivery is a QUOTING message: the envelope rides the block,
        // the result stays where it landed — the job line, named by the
        // merge's second parent and materialized by every projection.
        const payload = died ? `[job ${name} fault] ${out}` : { head: `[job ${name} done]` }
        this.d.land(target, payload, name, from)
      }
      tape.dropRun(name)
      this.close(name, from)
    } catch {
      return
    }
  }

  /**
   * The line's closing act, after its delivery is on the tape: the name
   * re-binds to the finished tip — reading by name keeps meeting the work
   * — and the head retires: a head is the machine's promise that a line
   * may still advance, and a delivered job never will. Content outlives
   * state; the register file holds only the living.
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
