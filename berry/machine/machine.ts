import type { JsonValue } from "../core/json.ts"
import { fault, isFault } from "../core/fault.ts"
import type { Fault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import { Block, MESSAGE_TYPE } from "../core/block.ts"
import type { HeadName } from "../core/names.ts"
import type { HeadState } from "../core/head.ts"
import type { BlockAddress } from "../core/address.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { Log } from "../ports/log.ts"
import { SILENT } from "../ports/log.ts"
import type { SurfaceStatement } from "../mmi/context.ts"
import { Head } from "./head.ts"
import { Step } from "./step.ts"
import { unknownBlockFault } from "./step-view.ts"
import type { StepParts } from "./step.ts"
import { Carries } from "./carries.ts"
import { Observation } from "./observation.ts"
import { commitWithFenceRetry } from "./fence.ts"
import type { RecoveryParts } from "./recovery.ts"
import { recoverHead } from "./recovery.ts"

export type MachineParts = Omit<StepParts, "signal"> &
  Readonly<{
    /** The failure ladder's base silent delay (§10.13); each silent rung
     * doubles it. */
    baseDelayMs?: number
    /** Injectable for witnesses; real machines sleep. */
    sleep?: (ms: number) => Promise<void>
    /** Injectable for witnesses; real machines read the clock. Paces
     * the observation heartbeat (§10.10), never a record. */
    now?: () => number
    /** §18.3: the `machine.scheduler` channel — input, wake, verdicts,
     * retries, interrupts; unwired says nothing. */
    schedulerLog?: Log
  }>

type LadderState = { delayMs: number; strikes: number; fingerprint: string }

/** The doubling stops here: past ~21 unbounded doublings the host timer
 * clamps to milliseconds and the silent rung becomes a hot loop. */
const MAX_RETRY_DELAY_MS = 60_000

/** §7.9: what severed a committed call flavors its terminal fault — the
 * status still comes from the one terminal table (§14.6). */
const INTERRUPT_CAUSE: Fault = {
  code: "call_interrupted",
  detail: { mend: "an interrupt severed this call before it settled; verify any external effect before repeating" },
}
const SEVERED_CAUSE: Fault = {
  code: "call_unsettled",
  detail: { mend: "the settling step ended before this call settled; verify any external effect before repeating" },
}

const realSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Machine — scheduling and Step coordination (§20). One instance runs at
 * most one Step per Head; the runtime scheduler is only a local
 * efficiency guard, the persisted CAS stays the correctness fence
 * (§6.4). The one failure ladder (§10.13) climbs only for a debt —
 * queued input or a continuation Machine itself asked for — remembered
 * here across attempts, because a fresh scheduler loop holds no memory
 * of its cause.
 */
export class Machine {
  private readonly parts: MachineParts
  private readonly step: Step
  private readonly sleep: (ms: number) => Promise<void>
  private readonly baseDelayMs: number
  private readonly log: Log
  private readonly running = new Map<HeadName, Promise<void>>()
  private readonly nudged = new Set<HeadName>()
  private readonly continuation = new Set<HeadName>()
  private readonly ladder = new Map<HeadName, LadderState>()
  private readonly taught = new Map<HeadName, number>()
  private readonly signals = new Map<HeadName, AbortController>()
  private readonly interrupted = new Set<HeadName>()
  /** §7.7: a bare interrupt cancels without scheduling — the flag makes
   * the terminalization wake rest instead of re-running the pass. */
  private readonly stopRequested = new Set<HeadName>()
  private readonly surfaceRegister = new Map<string, string>()
  readonly observation: Observation

  constructor(parts: MachineParts) {
    this.parts = parts
    this.observation = new Observation(parts.now)
    this.step = new Step({
      ...parts,
      carries: parts.carries ?? new Carries(), // §10.15: runtime memory; restart forgets
      surfaces: () => [...(parts.surfaces?.() ?? []), ...this.surfaceStatements()], // §10.8
      wake: (head) => this.wake(head), // §7.5: the Step wakes the foreign targets its commits made runnable
    })
    this.sleep = parts.sleep ?? realSleep
    this.baseDelayMs = parts.baseDelayMs ?? 1000
    this.log = parts.schedulerLog ?? SILENT
  }

  /** §10.8: a surface states what it is and can render — scrubbed and
   * capped, keyed by surface name, asserted on nobody's behalf; restart
   * forgets it and surfaces re-announce. */
  announceSurface(surface: string, statement: string): void {
    const scrubbed = this.parts.redact === undefined ? statement : this.parts.redact.text(statement)
    this.surfaceRegister.set(surface.slice(0, 64), scrubbed.slice(0, 2048))
  }

  private surfaceStatements(): readonly SurfaceStatement[] {
    return [...this.surfaceRegister.entries()].map(([surface, statement]) => ({ surface, statement }))
  }

  private recoveryParts(wake: boolean): RecoveryParts {
    return {
      records: this.parts.records,
      handlers: this.parts.handlers,
      ...(this.parts.manager === undefined ? {} : { manager: this.parts.manager }),
      ...(wake ? { wake: (head: HeadName) => this.wake(head) } : {}),
    }
  }

  /** Boot (§5.12): recovery before any pass — every open Head settles its
   * unfinished committed calls and marks its unrecoverable sessions
   * `lost` (§11.13); then, from the post-recovery truth — a resumed
   * delivery may have enqueued on any Head — every open Head with a
   * debt wakes. Scheduling never rescans the store afterwards. */
  async start(): Promise<void> {
    const records = this.parts.records
    for await (const head of records.listHeads(await records.snapshot())) {
      if (head.status !== "open") continue
      const debt = await recoverHead(this.recoveryParts(false), head.name, { scanLost: true })
      if (debt.continuation) this.continuation.add(head.name)
    }
    for await (const head of records.listHeads(await records.snapshot())) {
      if (head.status !== "open") continue
      if (head.inputQueue.length > 0 || this.continuation.has(head.name)) this.wake(head.name)
    }
  }

  /** §7.1: send resolves its address once, enqueues the BlockId on the
   * target and never copies the block; a closed target faults. */
  async send(to: HeadName, address: BlockAddress): Promise<void> {
    const records = this.parts.records
    const at = await records.snapshot()
    let block: BlockId
    if ("block" in address) {
      if (at.block(address.block) === undefined) {
        throw unknownBlockFault((id) => at.block(id), at.blockIds(), address.block) // §17 Priors 3: a pasted typo teaches, never a dead end
      }
      block = address.block
    } else {
      const state = at.ref(address.ref)
      if (state === undefined) throw fault("ref_unresolved", { ref: address.ref })
      block = state.block
    }
    await commitWithFenceRetry(records, to, (state) => new Head(state).enqueue([block]))
    this.log.debug("input", { head: to, block })
    this.taught.delete(to) // §10.13: user ingress re-arms a rested head
    this.stopRequested.delete(to) // §7.7: new input supersedes an unconsumed stop — the sender wants an answer
    this.wake(to) // §7.5: an idle target becomes runnable
  }

  /** §7.7: interrupt is Machine ingress — the epoch increments, the
   * active Step's AbortSignal fires, an optional cause enqueues
   * atomically with the fence. */
  async interrupt(head: HeadName, cause?: BlockId): Promise<void> {
    await commitWithFenceRetry(this.parts.records, head, (state) => new Head(state).interrupt(cause))
    this.log.info("interrupt", { head, cause: cause ?? null })
    this.interrupted.add(head) // §7.9: the next look terminalizes what the fence stranded
    if (cause === undefined) this.stopRequested.add(head) // §7.7: a bare interrupt cancels without scheduling
    this.taught.delete(head) // §10.13: user ingress re-arms a rested head
    this.ladder.delete(head)
    this.signals.get(head)?.abort()
    this.wake(head) // the wake is the §7.9 terminalization duty; whether a pass follows is §7.7's call
  }

  wake(head: HeadName): void {
    this.log.debug("wake", { head, running: this.running.has(head) })
    if (this.running.has(head)) {
      this.nudged.add(head)
      return
    }
    const loop = this.loop(head).finally(() => {
      this.running.delete(head)
      this.signals.delete(head)
      this.observation.idle(head)
      if (this.nudged.delete(head)) this.wake(head)
    })
    // §16.4: a scheduler failure emits a structured runtime fault before
    // the idle notification — never swallowed as apparent work.
    this.running.set(
      head,
      loop.catch((error) => {
        const failure = isFault(error) ? error.fault : { code: "scheduler_failed", detail: String(error) }
        this.log.error("scheduler failed", { head, code: failure.code })
        this.observation.fault(head, failure)
      }),
    )
  }

  /** Resolves when every loop has gone quiet. */
  async quiesce(): Promise<void> {
    while (this.running.size > 0) {
      await Promise.all([...this.running.values()])
    }
  }

  private async headState(name: HeadName): Promise<HeadState | undefined> {
    const records = this.parts.records
    return records.getHead(await records.snapshot(), name)
  }

  private async loop(head: HeadName): Promise<void> {
    while (true) {
      this.nudged.delete(head)
      // §7.9/§14.15 at runtime: unfinished committed calls settle before
      // any pass — a strand behind newer blocks would compose an
      // unanswerable window forever. An interrupt terminalizes by the
      // §7.9 table; any other severed step resumes what is internal and
      // terminalizes the rest, exactly as boot does.
      const interrupted = this.interrupted.delete(head)
      const stopped = this.stopRequested.delete(head)
      const recovered = await recoverHead(
        this.recoveryParts(true),
        head,
        interrupted ? { cause: INTERRUPT_CAUSE, terminalize: true } : { cause: SEVERED_CAUSE },
      )
      if (recovered.continuation) this.continuation.add(head)
      // §7.7/§16.3: a bare interrupt cancels without scheduling — the
      // strand terminalized above, the queued debt stays readable, and
      // the head idles until new ingress re-arms it. A stop must stop:
      // a live glass watched its stop button restart the very
      // generation it had just cancelled, because the aborted pass left
      // its input queued and the loop read that debt as work.
      if (stopped) {
        this.log.info("stopped", { head })
        return
      }
      const state = await this.headState(head)
      if (state === undefined || state.status !== "open") return
      const debt = state.inputQueue.length > 0 || this.continuation.has(head)
      if (!debt) return // §10.13: a Head woken with nothing owed stays quiet

      const controller = new AbortController()
      this.signals.set(head, controller)
      const fingerprint = `${state.tip}:${state.epoch}:${state.inputQueue.length}`
      this.observation.begin(head)
      try {
        const outcome = await this.step.run(head, controller.signal, (seen) => {
          if (seen.kind === "event") this.observation.event(head, seen.event)
          else this.observation.phase(head, seen.phase)
        })
        this.log.debug("verdict", { head, kind: outcome.kind })
        if (outcome.kind === "settled") {
          this.ladder.delete(head) // §10.13: the first settlement resets the ladder
          this.taught.delete(head)
          this.observation.settled(head, outcome.tip)
          if (outcome.continuation) this.continuation.add(head)
          else this.continuation.delete(head)
          continue
        }
        if (outcome.kind === "fence-lost") continue // §16.2: silently; the next look re-reads the truth
        if (outcome.kind === "fault") {
          this.log.warn("pass failed", { head, code: outcome.fault.code, phase: outcome.phase })
          this.observation.fault(head, outcome.fault) // §16.4
          if (outcome.phase === "compose") {
            // §10.13: deterministic for the StepView — an unchanged rerun
            // ends identically by construction, so the silent rung is
            // skipped and the fault lands as teaching from the first
            // strike, carrying the one act that can change it.
            if (this.rests(head, outcome.fault)) return
            await this.teach(head, outcome.fault)
            this.ladder.delete(head)
            continue
          }
          // output class: a rerun samples anew — one silent rung, then teach.
          if ((await this.climb(head, "empty", outcome.fault, fingerprint)) === "rests") return
          continue
        }
        this.observation.fault(head, outcome.fault) // §16.4: before the idle notification
        if ((await this.climb(head, "empty", outcome.fault, fingerprint)) === "rests") return // §10.12 quiescent pass
      } catch (error) {
        if (controller.signal.aborted) continue // §10.11: an outer abort is never a stall
        const failure = isFault(error) ? error.fault : { code: "model_transport", detail: String(error) }
        if (failure.code === "head_closed" || failure.code === "head_unknown") return // the head is gone; nothing owes an answer here
        this.log.warn("pass failed", { head, code: failure.code })
        this.observation.fault(head, failure) // §16.4
        // §10.5/§10.13: model_media_unsupported is deterministic — the
        // dialect refused before any request, so a silent wire retry
        // would end identically forever; it teaches from the first
        // strike, exactly like the window's own no-progress wall.
        if (failure.code === "model_no_progress" || failure.code === "model_media_unsupported") {
          if (this.rests(head, failure)) return // §10.13: the head rests, the debt stays
          await this.teach(head, failure) // §10.13: skips the silent rung — lands from the first strike
          this.ladder.delete(head)
          continue
        }
        await this.climb(head, "wire", failure, fingerprint) // transport or model_timeout
      }
    }
  }

  /** §10.13 the top rung: a teaching that changed nothing must not be
   * repeated forever — a live machine looped teach → empty → teach,
   * burning two provider calls per cycle unboundedly. After two landed
   * teachings with no settlement between, the head rests: the loop ends
   * with a structured fault on the observation channel, the queued debt
   * stays readable, and user ingress re-arms the ladder. */
  private rests(head: HeadName, failure: Fault): boolean {
    if ((this.taught.get(head) ?? 0) < 2) return false
    this.log.error("head rests", { head, code: failure.code })
    this.observation.fault(head, {
      code: "model_stalled",
      detail: { last: failure.code, teachings: this.taught.get(head) ?? 0, mend: "two teachings changed nothing; the head rests — new input re-arms it" },
    })
    return true
  }

  /** The class rungs (§10.13). Wire faults retry silently with a
   * doubling delay while failures continue and never land as input — no
   * act of the window changes a dead wire. An empty pass costs one
   * silent doubling delay; a second over the same unchanged window
   * becomes ordinary input the next pass reads. */
  private async climb(head: HeadName, kind: "wire" | "empty", failure: Fault, fingerprint: string): Promise<"rests" | undefined> {
    const state = this.ladder.get(head) ?? { delayMs: this.baseDelayMs, strikes: 0, fingerprint }
    if (kind === "empty") {
      const strikes = state.fingerprint === fingerprint ? state.strikes + 1 : 1
      if (strikes >= 2) {
        if (this.rests(head, failure)) return "rests"
        await this.teach(head, failure)
        this.ladder.delete(head)
        return
      }
      this.ladder.set(head, { delayMs: Math.min(state.delayMs * 2, MAX_RETRY_DELAY_MS), strikes, fingerprint })
      this.log.info("retry", { head, kind, delayMs: state.delayMs })
      this.observation.retrying(head, failure, state.delayMs) // §10.13: silent toward the record, stated on the channel
      await this.sleep(state.delayMs)
      return
    }
    this.ladder.set(head, { delayMs: Math.min(state.delayMs * 2, MAX_RETRY_DELAY_MS), strikes: state.strikes, fingerprint })
    this.log.info("retry", { head, kind, delayMs: state.delayMs })
    this.observation.retrying(head, failure, state.delayMs) // §10.13: silent toward the record, stated on the channel
    await this.sleep(state.delayMs)
  }

  /** §10.13: the failure becomes ordinary input the next pass reads,
   * carrying the one act that can change it. */
  private async teach(head: HeadName, failure: Fault): Promise<void> {
    const payload: JsonValue = {
      role: "user",
      parts: [
        {
          kind: "json",
          value: {
            fault: failure.code,
            detail: failure.detail ?? null,
            act: "this window produced nothing that settles; change something — answer in words, make a lawful call, or close",
          },
        },
      ],
    }
    const block = Block.create({ type: MESSAGE_TYPE, payload, provenance: { kind: "machine", data: { op: "failure" } }, parents: [] })
    await commitWithFenceRetry(this.parts.records, head, (state) => new Head(state).enqueue([block.id]), [block])
    this.taught.set(head, (this.taught.get(head) ?? 0) + 1)
    this.log.info("failure landed as input", { head, code: failure.code })
  }
}
