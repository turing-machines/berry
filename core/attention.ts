import { backoff } from './delivery.ts'
import type { Defer } from './ports.ts'

/**
 * ATTENTION — the scheduling mechanics of the model's turns (§10). The
 * one scarce resource of a language machine is its completions; this
 * organ rations the MACRO half of the very resource the transformer's
 * attention spends inside a completion: which line's mail earns the
 * model's attention next. The micro half — what the model attends to
 * within its window — lives inside the CPU, behind the Model port,
 * and the machine never reaches it. One word, one resource, two
 * scales. This organ owns the MECHANICS — the mailbox order, the
 * owed re-wake timers, the fresh-input subscriptions, the abort
 * handles — while every JUDGMENT stays with the reader that owns its
 * state: what counts as unpaid mail is the mail reader's (machine),
 * what may CUT a wait is the one urgency reader's (the turn engine's
 * stale closure), and what a drain owes when it ends is decided at the
 * drain, which calls arm or calm here.
 *
 * THE URGENCY LADDER — interruption is not one thing but a depth, and
 * each depth is a privilege a source has earned (every rung bought with
 * a tape). The rungs, with the home of each:
 *
 *   queue   anything may knock (machine.wake) — the knock schedules a
 *           catch-up turn through the mailbox order here and preempts
 *           nothing: input is not urgency by default, and consecutive
 *           knocks collapse.
 *   cut     OUTSIDE words landing on a line cut its running peripheral
 *           wait — the subscription plumbing lives here (waitFresh /
 *           pulse), the eligibility with the one urgency reader: the
 *           machine's own deliveries are mail, never urgency — it does
 *           not interrupt itself (the probe-avalanche tape: every
 *           probe's corpse cut the next probe's wait, 25 detached bash
 *           lines).
 *   stale   a completion in flight is never shot down — its FRUIT is
 *           judged at landing by the turn engine (freshness law: the
 *           countermanded-spawn tape), and nothing of a stale step
 *           lands or runs.
 *   abort   only the operator kills a thought mid-completion — the
 *           hand on the glass (abort, on the handles held here).
 *
 * A new source of interruption is CLASSIFIED into a rung, never
 * mechanized beside the ladder.
 *
 * THE MAILBOX ORDER (queuedOn): one line's turns run strictly after
 * everything that line already queued — two lines never block each
 * other, and a turn never races its own line. THE OWED RE-WAKE
 * (arm/calm, §10): a drain that ends with mail still standing arms a
 * self-firing knock, doubling while the weather lasts, reset by the
 * first drain that ends clean — so unpaid mail always holds a bound
 * wake and a dead hour is unconstructible; a crash loses the timers,
 * and the boot sweep at the door pays the same debt from the tape.
 * This organ reads no tape and holds no policy — three deps, all
 * clocks and re-entry.
 */

export type AttentionDeps = {
  /** The clock behind owed re-wakes. */
  defer: Defer
  /** The re-wake backoff base (budgets.rewake). */
  rewakeBase: number
  /** The re-knock an armed re-wake fires — the machine's own wake entrance. */
  knock(line: string): void
}

export class Attention {
  private readonly d: AttentionDeps
  /** Per-line mailbox chains — the turn order. */
  private readonly chains = new Map<string, Promise<unknown>>()
  private inFlight = 0
  /** Lines mid-step right now, by their cancel handles. */
  private readonly stepping = new Map<string, AbortController>()
  /** The owed re-wakes (§10) — armed by an unpaid drain, stood down by a clean one. */
  private readonly rewakes = new Map<string, { cancel: () => void; delay: number }>()
  /** Fresh-input subscriptions: sync waits per line, pulsed at every wake. */
  private readonly pulses = new Map<string, Set<() => void>>()

  constructor(d: AttentionDeps) {
    this.d = d
  }

  /** Runs work in a line's mailbox: after everything that line queued so far. */
  queuedOn<T>(line: string, work: () => Promise<T>): Promise<T> {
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

  /** True while any mailbox work is in flight — the quiescence question's half. */
  get busy(): boolean {
    return this.inFlight > 0
  }

  /** Every chain settled once — the quiescence loop's await. */
  chained(): Promise<void> {
    return Promise.all([...this.chains.values()]).then(() => undefined)
  }

  /** Lines mid-step right now — a slow provider holds a step for minutes with no block landing, and tape-quiet alone would call a working machine idle. */
  get steppingNow(): string[] {
    return [...this.stepping.keys()]
  }

  /** A turn begins: its cancel handle stands while it runs. */
  enter(line: string, ctl: AbortController): void {
    this.stepping.set(line, ctl)
  }

  /** The turn ended: the handle retires — unless a newer turn already replaced it. */
  exit(line: string, ctl: AbortController): void {
    if (this.stepping.get(line) === ctl) this.stepping.delete(line)
  }

  /**
   * The ladder's deepest rung: cancel the RUNNING step of a line. The
   * in-flight completion aborts and the turn dies as the machine's own
   * lawful refusal — the trace lands as a block, the mail is consumed
   * (the operator's word answers it), and the line waits for its next
   * input. A line not stepping is a no-op — the press need not race the
   * turn.
   */
  abort(line: string): void {
    this.stepping.get(line)?.abort()
  }

  /**
   * The cut rung's subscription half: a sync wait on `line` asks to be
   * pulsed when input lands. The subscriber re-checks the tape (the one
   * urgency reader decides what is genuinely new), so a spurious pulse
   * costs nothing.
   */
  waitFresh(line: string, cb: () => void): () => void {
    const set = this.pulses.get(line) ?? new Set()
    set.add(cb)
    this.pulses.set(line, set)
    return () => {
      set.delete(cb)
      if (!set.size) this.pulses.delete(line)
    }
  }

  /** Pulse a line's subscribed waits — every wait when no line is named. */
  pulse(line?: string): void {
    for (const n of line ? [line] : [...this.pulses.keys()])
      for (const cb of this.pulses.get(n) ?? []) cb()
  }

  /**
   * Arm a line's owed re-wake (§10): the knock fires by itself once the
   * backoff passes — a no-op if input already woke the line sooner, the
   * retry that pays the debt otherwise. Doubling while the weather
   * lasts, capped; a fired timer's entry stays so a second death keeps
   * escalating from where the first left off.
   */
  arm(line: string): void {
    const prior = this.rewakes.get(line)
    prior?.cancel()
    const delay = backoff(prior?.delay, this.d.rewakeBase)
    this.rewakes.set(line, { cancel: this.d.defer(delay, () => this.d.knock(line)), delay })
  }

  /** The weather cleared for this line: the owed wake stands down. A closed line's escalated backoff must never carry into the name's next incarnation. */
  calm(line: string): void {
    const r = this.rewakes.get(line)
    if (!r) return
    r.cancel()
    this.rewakes.delete(line)
  }
}
