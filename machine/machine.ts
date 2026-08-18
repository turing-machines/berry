import type { JsonValue } from "../core/json.ts"
import { isFault } from "../core/fault.ts"
import type { Fault } from "../core/fault.ts"
import type { BlockId, Bytes } from "../core/codec.ts"
import type { RecordSnapshot } from "../core/store-model.ts"
import { Block, machineProvenance, MESSAGE_TYPE } from "../core/block.ts"
import type { decodeBundle } from "../core/bundle.ts"
import type { HeadName } from "../core/names.ts"
import { isCalleeHeadName } from "../core/names.ts"
import type { HeadState } from "../core/head.ts"
import { HEAD_CLOSED, HEAD_UNKNOWN } from "../core/head.ts"
import type { Log } from "../ports/log.ts"
import { SILENT } from "../ports/log.ts"
import { exhausted } from "../ports/meter.ts"
import { NO_CARRIER } from "../ports/model.ts"
import type { Announcement, AttachOffer } from "../mmi/context.ts"
import { FAILED_PASS_ACT } from "../mmi/teachings.ts"
import { Head } from "./head.ts"
import { PROCESS_TYPE } from "../core/block.ts"
import { decodeProcessRecord } from "../core/process.ts"
import type { LiveProcess, LiveView } from "./process-manager.ts"
import type { RecordStore } from "../ports/record-store.ts"
import { Step } from "./step.ts"
import type { LiveSelection, StepParts } from "./step.ts"
import { compilePass, modelConfigOf } from "./compile.ts"
import { foldMapEntry, MODEL_CONFIG_KEY } from "../core/store.ts"
import type { ModelEntry } from "../ports/model.ts"
import { Carries } from "./carries.ts"
import { Observation } from "./observation.ts"
import { commitWithFenceRetry } from "./fence.ts"
import type { BlobIngress, CloseIngress, ClosureIngress, ClosureOrigin, IngressDeps, ModelIngress, RunIngress, SendIngress } from "./ingress.ts"
import { ingressBlob, ingressClose, ingressClosure, ingressModel, ingressRun, ingressSend, ingressTranscript } from "./ingress.ts"
import { sleepUnlessAborted } from "./sleep.ts"
import type { RecoveryParts } from "./recovery.ts"
import { INTERRUPT_CAUSE, recoverHead, SEVERED_CAUSE } from "./recovery.ts"

export type MachineParts = StepParts &
  Readonly<{
    /** The failure ladder's base silent delay (§10.13); each silent rung
     * doubles it. */
    baseDelayMs?: number
    /** Injectable for witnesses; real machines sleep — and the head's
     * interrupt cuts the sleep (§7.7: a stop never waits out a backoff). */
    sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
    /** §19.3/§10.14: the machine's ONE time sense, supplied by the
     * assembly — never ambient (a `= Date.now` default once ran
     * production on a second clock the witnesses never saw). Paces
     * the observation heartbeat (§10.10), never a record. */
    now: () => number
    /** §18.3: the `machine.scheduler` channel — input, wake, verdicts,
     * retries, interrupts; unwired says nothing. */
    schedulerLog?: Log
  }>

/** §10.13: the failure ladder's base silent delay — the one home of the
 * number; composition names it, tests may override. */
export const DEFAULT_BASE_DELAY_MS = 1000

/** §10.8: an announcement's statement cap. Clients read the mirrored
 * constant in server/wire.ts; this export exists so the walls witness
 * (tests/laws/dependencies.test.ts) pins the two as ONE number instead
 * of trusting a comment ("must stay under 2048" once held only by
 * prose while the machine cut silently). */
export const ANNOUNCE_STATEMENT_CAP = 2048

type LadderState = { delayMs: number; strikes: number; fingerprint: string }

/** The doubling stops here: past ~21 unbounded doublings the host timer
 * clamps to milliseconds and the silent rung becomes a hot loop. */
const MAX_RETRY_DELAY_MS = 60_000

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
  /** The Step's own composed parts — kept so a birth-time composition
   * (THE WAITING LINE's prime) reads exactly what a pass would. */
  private readonly stepParts: StepParts
  /** Every out-of-settlement write goes through this store — its
   * commit announces itself (§10.6). */
  private readonly ingressRecords: RecordStore
  private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>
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
  private readonly announced = new Map<string, Readonly<{ statement: string; attach?: readonly AttachOffer[] }>>()
  /** §16.9: set once at shutdown — wakes become no-ops and loops end
   * at their next look, so nothing schedules under the drains. */
  private stopping = false
  readonly observation: Observation

  constructor(parts: MachineParts) {
    this.parts = parts
    this.observation = new Observation(parts.now)
    // §7.11 THE RECORD WAKES: runnability follows the record — every
    // commit wakes every head it changed, and the loop's debt test
    // decides quietly. No author remembers to wake: the hand-placed
    // wake class (a delivered head slept until its next ingress; a
    // send-to-callee raced the driver) is unrepresentable, because
    // there is no wake to forget. The wake gate itself refuses driven
    // callees (§14.11).
    const records = parts.records
    const waking: RecordStore = {
      line: records.line,
      snapshot: () => records.snapshot(),
      commit: async (change) => {
        await records.commit(change)
        for (const held of change.headChanges) this.wake(held.name)
      },
    }
    this.stepParts = {
      ...parts,
      records: waking,
      carries: parts.carries ?? new Carries(), // §10.15: runtime memory; restart forgets
      announcements: () => [...(parts.announcements?.() ?? []), ...this.announcements()], // §10.8
    }
    this.step = new Step(this.stepParts)
    this.sleep = parts.sleep ?? sleepUnlessAborted
    this.baseDelayMs = parts.baseDelayMs ?? DEFAULT_BASE_DELAY_MS
    this.log = parts.schedulerLog ?? SILENT
    // §10.6 totality — THE COMMIT ANNOUNCES ITSELF: every out-of-
    // settlement commit derives its notices from its own HeadChanges,
    // so no ingress author can forget one. The silent-writer class
    // fired repeatedly (a landed closure, the door's run, a flushed
    // interrupt each needed its own hand-placed notice) before this
    // ONE home replaced the per-door memory: a birth or a close moves
    // the graph, any head change moves that head's record/queue truth,
    // and a blocks-only commit (a landed closure bundle) grows the
    // graph. Settlements keep the scheduler's own richer `settled`.
    this.ingressRecords = {
      line: waking.line,
      snapshot: () => waking.snapshot(),
      commit: async (change) => {
        await waking.commit(change)
        let graph = change.headChanges.length === 0 && change.blocks.length > 0
        for (const held of change.headChanges) {
          if (held.expect === null || held.status === "closed") graph = true
          this.observation.queueChanged(held.name)
        }
        if (graph) this.observation.graphChanged()
      },
    }
    // §10.6: the manager's own writes (a process frame's enqueue, its
    // unattached evidence) announce through the same one store.
    parts.manager?.rebindRecords(this.ingressRecords)
  }

  /** §10.8: a client states what it is and can render — scrubbed and
   * capped, keyed by client name, asserted on nobody's behalf; restart
   * forgets it and clients re-announce. §12.13: attach OFFERS ride the
   * same fact structurally — opaque strings the machine never
   * interprets; the attach reservation (§12.8) matches them by
   * equality, and the region lists them so the model reads what to
   * name instead of guessing what a client renders. */
  announce(client: string, statement: string, attach?: readonly AttachOffer[]): void {
    const scrubbed = this.parts.redact === undefined ? statement : this.parts.redact.text(statement)
    const offers = (attach ?? [])
      .slice(0, 8)
      .map((held) => ({ offer: held.offer.slice(0, 64), wire: held.wire.slice(0, 64), presentation: held.presentation.slice(0, 64) }))
      .filter((held) => held.offer !== "")
    this.announced.set(client.slice(0, 64), { statement: scrubbed.slice(0, ANNOUNCE_STATEMENT_CAP), ...(offers.length === 0 ? {} : { attach: offers }) })
  }

  private announcements(): readonly Announcement[] {
    return [...this.announced.entries()].map(([client, held]) => ({ client, statement: held.statement, ...(held.attach === undefined ? {} : { attach: held.attach }) }))
  }

  /** §10.9/§10.6: the head's LIVE processes — the same one registry
   * lookup that feeds the PROCESSES region, exposed for the read door:
   * a page drawing the machine must see what the model sees. */
  liveProcesses(head: HeadName): readonly LiveProcess[] {
    return this.parts.manager?.liveFor(head) ?? []
  }

  /** §11.17: the published live views — the registry's raw addresses,
   * exposed only for the /processes door (the glass's road); the
   * model-facing region above carries title and raise, never the url. */
  liveViews(head: HeadName): readonly LiveView[] {
    return this.parts.manager?.liveViewsFor(head) ?? []
  }

  private recoveryParts(): RecoveryParts {
    return {
      // §10.6/§7.5: LIVE recovery (a §7.9 terminalization after an
      // interrupt or a severed session) moves the record outside any
      // settlement — its commits announce like every other, and the
      // commit itself wakes what it changed (THE RECORD WAKES).
      records: this.ingressRecords,
      handlers: this.parts.handlers,
      ...(this.parts.manager === undefined ? {} : { manager: this.parts.manager }),
      blobs: this.parts.blobs, // §11.13: revival projects program bytes from the graph
      log: this.log,
    }
  }

  /** Boot (§5.12): recovery before any pass — every open Head settles its
   * unfinished committed calls and marks its unrecoverable sessions
   * `lost` (§11.13); then, from the post-recovery truth — a resumed
   * delivery may have enqueued on any Head — every open Head with a
   * debt wakes. Scheduling never rescans the store afterwards. */
  async start(): Promise<void> {
    const records = this.parts.records
    for (const head of (await records.snapshot()).headsInNameOrder()) {
      if (head.status !== "open") continue
      const debt = await recoverHead(this.recoveryParts(), head.name, { scanLost: true })
      if (debt.continuation) this.continuation.add(head.name)
    }
    const at = await records.snapshot()
    for (const head of at.headsInNameOrder()) {
      if (head.status !== "open") continue
      // §11.13: BOOT HEALS the queue by reading — an earlier rendering
      // enqueued the machine's own housekeeping (suspensions, revivals,
      // muted boot output), and those entries have no place in an
      // input queue: they leave it here, once, while the graph keeps
      // every block. The queue is thereafter loud by construction, so
      // the feed, the pulse and the wake all read its bare length
      // truthfully (a legacy pause once stood in the chat as a pending
      // item with a spinner).
      const loud = head.inputQueue.filter((id) => !this.quietEntry(at, id))
      if (loud.length !== head.inputQueue.length) {
        await this.ingressRecords.commit({ blocks: [], headChanges: [new Head(head).advance(head.tip, head.inputQueue.length, loud)] })
      }
      if (loud.length > 0 || this.continuation.has(head.name)) this.wake(head.name)
    }
  }

  /** §11.13: the ONE reading of a queued entry's nature — lifecycle
   * records and a muted revived session's output are the machine's
   * own housekeeping, never conversation input. Used at exactly one
   * seam: boot's queue healing above. */
  private quietEntry(at: RecordSnapshot, id: BlockId): boolean {
    const block = at.block(id)
    if (block === undefined || block.type !== PROCESS_TYPE) return false
    try {
      const record = decodeProcessRecord(block.payload)
      if (record.event === "suspended" || record.event === "revived" || record.event === "lost") return true
      return this.parts.manager?.isQuiet(record.process) === true
    } catch {
      return false // an unreadable block is nobody's housekeeping
    }
  }

  /** §7.1: send enqueues the BlockId on the target and never copies the
   * block; a closed target faults. Existence is the store's verdict —
   * `head_enqueue_dangling` under the fence (§6.5) is the one witness,
   * and every production caller commits the block in the same breath. */
  async send(to: HeadName, block: BlockId): Promise<void> {
    // §10.13/§7.7: the re-arm flags land BEFORE the commit — the
    // commit's own wake (§7.11) must observe them.
    this.taught.delete(to) // §10.13: user ingress re-arms a rested head
    this.stopRequested.delete(to) // §7.7: new input supersedes an unconsumed stop — the sender wants an answer
    // §10.6: the enqueue announces itself through the ingress store —
    // a second glass on this head must not wait for a settlement.
    await commitWithFenceRetry(this.ingressRecords, to, (state) => new Head(state).enqueue([block]))
    this.log.debug("input", { head: to, block })
  }

  /** §7.7: interrupt is Machine ingress — the epoch increments, the
   * active Step's AbortSignal fires; a bare interrupt flushes the queue
   * in the same fence commit (cancel cancels the whole debt), a caused
   * one keeps it and enqueues the cause atomically. */
  async interrupt(head: HeadName, cause?: BlockId): Promise<void> {
    // §7.9/§7.7: the flags land BEFORE the commit — the commit's own
    // wake (§7.11) is the terminalization duty, and the loop it starts
    // must already read the interrupt's truth.
    this.interrupted.add(head) // §7.9: the next look terminalizes what the fence stranded
    if (cause === undefined) this.stopRequested.add(head) // §7.7: a bare interrupt cancels without scheduling
    this.taught.delete(head) // §10.13: user ingress re-arms a rested head
    this.ladder.delete(head)
    // §7.7/§10.6: the flush is ANNOUNCED through the ingress store — a
    // bare interrupt empties the queue with no settlement ever
    // following; as a silent write it once left a glass showing the
    // flushed message for ten minutes over an idle machine.
    try {
      await commitWithFenceRetry(this.ingressRecords, head, (state) => new Head(state).interrupt(cause))
    } catch (error) {
      // A refused interrupt performed no act — its flags must not
      // outlive it: an interrupt faulting head_unknown once could leave
      // a stale stop pair that silently halted a head LATER born under
      // that very name (names are minted fresh, never reused, so the
      // pair would sit armed forever).
      this.interrupted.delete(head)
      this.stopRequested.delete(head)
      throw error
    }
    this.log.info("interrupt", { head, cause: cause ?? null })
    this.signals.get(head)?.abort()
  }

  wake(head: HeadName): void {
    if (this.stopping) return // §16.9: nothing schedules under the drains
    // §14.11: a driven callee completes through its caller's driver —
    // the scheduler never runs one. Without this gate a send-to-callee
    // (or the callee's own settlement commits, §7.11) would start a
    // second stepper racing the driver on the same head.
    if (isCalleeHeadName(head)) return
    this.log.debug("wake", { head, running: this.running.has(head) })
    if (this.running.has(head)) {
      this.nudged.add(head)
      return
    }
    // §16.4: a scheduler failure emits a structured runtime fault BEFORE
    // the idle notification — the catch chains ahead of the cleanup, so
    // the order cannot invert.
    const loop = this.loop(head)
      .catch((error: unknown) => {
        const failure = isFault(error) ? error.fault : { code: "scheduler_failed", detail: String(error) }
        this.log.error("scheduler failed", { head, code: failure.code })
        this.observation.fault(head, failure)
      })
      .finally(() => {
        this.running.delete(head)
        this.signals.delete(head)
        this.observation.idle(head)
        if (this.nudged.delete(head)) this.wake(head)
      })
    this.running.set(head, loop)
  }

  /** Resolves when every loop has gone quiet. */
  async idle(): Promise<void> {
    while (this.running.size > 0) {
      await Promise.all([...this.running.values()])
    }
  }

  /** §16.9: the FIRST half of shutdown — scheduling ends before
   * anything else drains. New wakes become no-ops, every live pass
   * aborts, and the call resolves when the last loop has gone quiet.
   * A shutdown that suspended sessions under a LIVE scheduler once
   * livelocked: the suspend's delivery fence-retried against passes
   * that kept winning the fence, while the machine started a fresh
   * model call milliseconds after the signal. */
  async stop(): Promise<void> {
    this.stopping = true
    for (const controller of this.signals.values()) controller.abort()
    await this.idle()
  }

  private async headState(name: HeadName): Promise<HeadState | undefined> {
    return (await this.parts.records.snapshot()).head(name)
  }

  private async loop(head: HeadName): Promise<void> {
    while (true) {
      if (this.stopping) return // §16.9: the loop ends at its next look
      this.nudged.delete(head)
      // §7.9/§14.15 at runtime: unfinished committed calls settle before
      // any pass — a strand behind newer blocks would compile an
      // unanswerable window forever. An interrupt terminalizes by the
      // §7.9 table; any other severed step resumes what is internal and
      // terminalizes the rest, exactly as boot does.
      const interrupted = this.interrupted.delete(head)
      const stopped = this.stopRequested.delete(head)
      const recovered = await recoverHead(
        this.recoveryParts(),
        head,
        interrupted ? { cause: INTERRUPT_CAUSE, terminalize: true } : { cause: SEVERED_CAUSE },
      )
      if (recovered.continuation) this.continuation.add(head)
      // §7.7/§16.3: a bare interrupt cancels the WHOLE debt — the queue
      // flushed in the interrupt's own fence commit, the strand
      // terminalized above (its interrupt terminals stop the §16.5 walk,
      // so a restart re-arms nothing either), and this clears the
      // runtime memory of a continuation the user cut before it
      // committed anything. A stop must stop: a live glass watched its
      // stop button restart the very generation it had just cancelled,
      // and a later one spun forever on a debt the cancel left standing.
      if (stopped) {
        this.continuation.delete(head)
        this.log.info("stopped", { head })
        return
      }
      const state = await this.headState(head)
      if (state === undefined || state.status !== "open") {
        // docs/LIVE.md: a closed head's live plumbing severs here —
        // the wire, the stream door; pure plumbing, nothing settles.
        this.parts.pump?.release(head)
        // §6.6: a closed name never returns — its runtime memory leaves
        // with it, or the scheduler's maps grow one dead entry per
        // closed head for the machine's whole life.
        this.continuation.delete(head)
        this.ladder.delete(head)
        this.taught.delete(head)
        this.stopRequested.delete(head)
        this.interrupted.delete(head)
        return
      }
      const debt = state.inputQueue.length > 0 || this.continuation.has(head)
      if (!debt) return // §10.13: a Head woken with nothing owed stays quiet

      // §10.20: the budget gate — an exhausted meter rests the head
      // BEFORE any provider spend. The debt stays owed and readable,
      // the register keeps the fault until a pass begins, and every
      // wake re-consults the gate, so a topped-up ceiling (a live
      // reading is composition's) resumes without restart. Exhaustion
      // is the environment's state, not the model's defect: no teaching
      // lands, because the pass that would read it is the very thing
      // the gate refuses.
      if (this.parts.meter !== undefined) {
        const reading = this.parts.meter.reading()
        if (exhausted(reading)) {
          this.log.info("budget exhausted", { head, spent: reading.spent, budget: reading.budget ?? 0 })
          this.observation.fault(head, {
            code: "model_budget_exhausted",
            detail: { spent: reading.spent, budget: reading.budget, unit: reading.unit },
          })
          return
        }
      }

      const controller = new AbortController()
      this.signals.set(head, controller)
      // §7.7: an interrupt that landed after the flag consumption above
      // aborted a spent (or absent) controller — the flags are the
      // authoritative catch, re-checked now that the live controller is
      // registered, so the pass the user just cancelled can never start.
      if (this.stopRequested.has(head) || this.interrupted.has(head)) continue
      const fingerprint = `${state.tip}:${state.epoch}:${state.inputQueue.length}`
      // §11.13: this pass delivers everything held — the revived
      // sessions are heard now and speak loud from here on.
      this.parts.manager?.heard(head)
      this.observation.begin(head)
      try {
        const outcome = await this.step.run(head, controller.signal, (reporting, seen) => {
          // §10.6: the running head stamped its own name — a driven
          // callee reports on ITS channel, never as the scheduled head.
          if (seen.kind === "event") this.observation.event(reporting, seen.event)
          else if (seen.phase === "idle") this.observation.idle(reporting)
          else this.observation.phase(reporting, seen.phase)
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
        // §7.7: the user's interrupt is an ACT, never a failure — a pass
        // cut under its own head's abort folds empty or faulty by
        // construction, and judging that corpse once dressed a cancel
        // as model_empty_pass with a stalled pill on a healthy line.
        // The catch below has always known this for a THROWN abort; a
        // verdict-shaped corpse is the same cancel. §7.9's
        // terminalization owns whatever the cut pass left behind.
        if (controller.signal.aborted) continue
        if (outcome.kind === "fault") {
          this.log.warn("pass failed", { head, code: outcome.fault.code, phase: outcome.phase })
          this.observation.fault(head, outcome.fault) // §16.4
          if (outcome.phase === "compile") {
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
          if ((await this.climb(head, "empty", outcome.fault, fingerprint, controller.signal)) === "rests") return
          continue
        }
        this.observation.fault(head, outcome.fault) // §16.4: before the idle notification
        if ((await this.climb(head, "empty", outcome.fault, fingerprint, controller.signal)) === "rests") return // §10.12 empty pass
      } catch (error) {
        if (controller.signal.aborted) continue // §10.11: an outer abort is never a stall
        const failure = isFault(error) ? error.fault : { code: "model_transport", detail: String(error) }
        if (failure.code === HEAD_CLOSED || failure.code === HEAD_UNKNOWN) return // the head is gone; nothing owes an answer here
        this.log.warn("pass failed", { head, code: failure.code, detail: failure.detail ?? null })
        this.observation.fault(head, failure) // §16.4
        // THE CARRIER owns transport below the port: network weather
        // never surfaces here. What does arrive is either the
        // carrier's terminal `no_carrier` — a stream that failed after
        // its first event — which the machine answers by re-running
        // the whole PASS, exactly as it re-runs a lost fence; or the
        // model's own deterministic conduct (no-progress, a refused
        // request, an unsupported modality), which teaches from the
        // first strike: a silent redo would end identically forever.
        if (failure.code === NO_CARRIER || !isFault(error)) {
          await this.climb(head, "redo", failure, fingerprint, controller.signal)
          continue
        }
        if (this.rests(head, failure)) return // §10.13: the head rests, the debt stays
        await this.teach(head, failure) // §10.13: skips the silent rung — lands from the first strike
        this.ladder.delete(head)
        continue
      } finally {
        // §7.7: the spent controller leaves the registry with its pass, so
        // an interrupt in the gap between passes cannot abort a dead
        // controller silently — the flag re-check above is the catch.
        if (this.signals.get(head) === controller) this.signals.delete(head)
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
      detail: { last: failure.code, teachings: this.taught.get(head) ?? 0, hint: "two teachings changed nothing; the head rests — new input re-arms it" },
    })
    return true
  }

  /** The class rungs (§10.13). A `redo` re-runs an unfinished pass —
   * the carrier's no_carrier, a fence-class corpse — with a doubling
   * delay: which pass to re-run is the machine's concern, transport
   * is not. An empty pass costs one silent doubling delay; a second
   * over the same unchanged window becomes ordinary input the next
   * pass reads. */
  private async climb(head: HeadName, kind: "redo" | "empty", failure: Fault, fingerprint: string, signal?: AbortSignal): Promise<"rests" | undefined> {
    // §16.9: a stopping machine climbs nothing — the aborted pass's
    // verdict must not announce a retry the loop will never run.
    if (this.stopping) return "rests"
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
      await this.sleep(state.delayMs, signal) // §7.7: an interrupt cuts the delay
      return
    }
    this.ladder.set(head, { delayMs: Math.min(state.delayMs * 2, MAX_RETRY_DELAY_MS), strikes: state.strikes, fingerprint })
    this.log.info("retry", { head, kind, delayMs: state.delayMs })
    this.observation.retrying(head, failure, state.delayMs) // §10.13: silent toward the record, stated on the channel
    await this.sleep(state.delayMs, signal) // §7.7: an interrupt cuts the delay
  }

  /** §10.13: the failure becomes ordinary input the next pass reads,
   * carrying the one act that can change it. */
  private async teach(head: HeadName, failure: Fault): Promise<void> {
    const payload: JsonValue = {
      role: "user",
      parts: [{ kind: "json", value: { fault: failure.code, detail: failure.detail ?? null, act: FAILED_PASS_ACT } }],
    }
    const block = Block.create({ type: MESSAGE_TYPE, payload, provenance: machineProvenance("failure"), parents: [] })
    // §10.6: a teaching that rests the head would otherwise sit queued
    // invisibly — the ingress store's commit announces it.
    await commitWithFenceRetry(this.ingressRecords, head, (state) => new Head(state).enqueue([block.id]), [block])
    this.taught.set(head, (this.taught.get(head) ?? 0) + 1)
    this.log.info("failure landed as input", { head, code: failure.code })
  }

  private ingressDeps(): IngressDeps {
    return {
      records: this.ingressRecords,
      blobs: this.parts.blobs,
      ...(this.parts.redact === undefined ? {} : { redact: this.parts.redact }),
      send: (to, block) => this.send(to, block),
    }
  }

  /** §7.2/§11.14: external send ingress — composition, scrub, commit and
   * delivery run here; a transport door only parses and answers. */
  ingressSend(head: HeadName, body: JsonValue): Promise<SendIngress> {
    return ingressSend(this.ingressDeps(), head, body)
  }

  /** §10.21: a live dialect's settled ASR takes the keyboard's ingress
   * road; the pump never gains a commit dependency. */
  ingressTranscript(head: HeadName, text: string): Promise<SendIngress> {
    return ingressTranscript(this.ingressDeps(), head, text)
  }

  /** §7.2's run gesture from a door — deterministic, the same branch
   * machinery the model's sys_run rides, no pass spent. */
  async ingressRun(caller: HeadName, body: JsonValue): Promise<RunIngress> {
    const born = await ingressRun(
      {
        ...this.ingressDeps(),
        ...(this.parts.providers === undefined ? {} : { providers: this.parts.providers }),
        liveCapable: async (model) => (await this.parts.model.card?.(model))?.live === true,
      },
      caller,
      body,
    )
    // THE LINE WAITS (docs/LIVE.md): an empty opening birthed an
    // unscheduled live line — the birth commit's own wake (§7.11)
    // finds no debt and passes by, so no pass runs and the door and
    // the vendor wire stand up HERE, over a birth composition (exactly
    // what a pass would read). The caller's first settled transcript
    // is then the first input that schedules the head.
    if (born.waiting) void this.primeLine(born.head)
    return born
  }

  /** Open a waiting line's plumbing at birth: compile once, hand the
   * pump the wire. A refused dial only logs — the door stands, and
   * the pump's wire-follows-the-bytes redial heals on the first word. */
  private async primeLine(head: HeadName): Promise<void> {
    const pump = this.parts.pump
    if (pump === undefined) return
    try {
      const snapshot = await this.parts.records.snapshot()
      const state = snapshot.head(head)
      if (state === undefined || state.status !== "open") return
      const composed = await compilePass(this.stepParts, state, snapshot)
      await pump.ensure(head, composed.config, composed.context)
    } catch (error) {
      this.log.warn("waiting line prime failed", { head, error: String(error) })
    }
  }

  /** docs/LIVE.md: the composition's admitted streaming model — the
   * same fact the brief states, served so a client's deterministic
   * dial can select it; undefined when none is admitted. */
  liveModel(): LiveSelection | undefined {
    return this.parts.liveModel
  }

  /** §10.22: the machine's model catalog — the union the mounted
   * adapters curate (each with its card where known), served for
   * pickers; empty when no adapter offers one. */
  models(): Promise<readonly ModelEntry[]> {
    return this.parts.model.list?.() ?? Promise.resolve([])
  }

  /** §10.22: each head's RESOLVED chat model — the one resolution the
   * compiler performs (compile.ts), served whole so a client shows
   * the standing selection; no second derivation. The caller's own
   * snapshot rides in so an index door reads ONE revision, never two
   * racing ones. */
  async headModels(at?: RecordSnapshot): Promise<ReadonlyMap<string, Readonly<{ provider: string; model: string }>>> {
    const snapshot = at ?? (await this.parts.records.snapshot())
    const reader = (id: BlockId) => snapshot.block(id)
    const out = new Map<string, Readonly<{ provider: string; model: string }>>()
    for (const state of snapshot.headsInNameOrder()) {
      try {
        // The single-key fold — one early-exit walk per head, not the
        // composer's full fold; core keeps the two from drifting (§8.4).
        out.set(state.name, modelConfigOf(this.parts.config, foldMapEntry(reader, state.tip, MODEL_CONFIG_KEY), reader).model)
      } catch {
        // a torn chain names no model for that head; the row stands
      }
    }
    return out
  }

  /** §7.2/§10.22: the client's model selection on a STANDING head —
   * the same one store mechanism and fence, the door's provenance.
   * The commit announces itself (§10.6): the ingress store's one
   * notice home tells every subscribed glass to re-read — the picker
   * on a second glass never shows a dead selection. */
  async ingressModel(head: HeadName, config: JsonValue): Promise<ModelIngress> {
    return ingressModel(
      { records: this.ingressRecords, ...(this.parts.providers === undefined ? {} : { providers: this.parts.providers }) },
      head,
      config,
    )
  }

  /** §6.7's one close mechanism from a door — deterministic, no pass;
   * the closure delivers to the caller and the closed head's own
   * wake lets its plumbing sever. */
  ingressClose(head: HeadName): Promise<CloseIngress> {
    return ingressClose({ records: this.ingressRecords }, head)
  }

  /** §5.6: closure ingress — the landing with optional delivery; an
   * outward door passes the origin it verified at its threshold. The
   * ingress store's own commit announces the landing (§10.6) — a
   * cursor left to guess once needed a safety poll. */
  ingressClosure(bundle: ReturnType<typeof decodeBundle>, head?: HeadName, origin?: ClosureOrigin): Promise<ClosureIngress> {
    return ingressClosure(this.ingressDeps(), bundle, head, origin)
  }

  /** §5.9/§11.14: blob-first byte ingress. */
  ingressBlob(bytes: Bytes, mediaType: string): Promise<BlobIngress> {
    return ingressBlob(this.ingressDeps(), bytes, mediaType)
  }
}
