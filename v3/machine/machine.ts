import type { JsonValue } from "../core/json.ts"
import { type Fault, asFault, fault } from "../core/fault.ts"
import { type BlockId, type Bytes, blobIdForBytes } from "../core/codec.ts"
import { type HeadName, refNameFrom } from "../core/names.ts"
import { type Block, BLOB_TYPE, createBlock } from "../core/block.ts"
import { decodeBlobPayload, encodeBlobPayload } from "../core/blob.ts"
import type { HeadState } from "../core/head.ts"
import { messageBlock } from "./changes.ts"
import { readTree } from "../aci/tree.ts"
import { screenEntryOf } from "../aci/written-screen.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import type { Llm } from "../ports/llm.ts"
import type { Computer } from "../ports/computer.ts"
import { type Log, type Logger, nullLog } from "../ports/log.ts"
import { SystoolTable } from "./systool-table.ts"
import { ProcessManager } from "./process-manager.ts"
import { StepEngine } from "./step.ts"
import { HeadRuntime } from "./head-runtime.ts"
import { type SeedContent, boot } from "./boot.ts"
import { recover } from "./recovery.ts"
import {
  type Capabilities,
  type HeadActivity,
  type MachineConfig,
  type MachineObserver,
  adapterProvenance,
  machineProvenance,
} from "./types.ts"

/**
 * A surface's statement is a fact about the world, not a document: bounded
 * so a chatty adapter cannot crowd out the standing prompt.
 *
 * IT IS TAKEN WHOLE OR NOT AT ALL. It used to be CLIPPED at this wall, and
 * a live tape paid for it: the web surface grew to 6530 characters, the
 * machine kept the first 4000 — cutting mid-sentence — and everything the
 * surface said after that was gone with nobody told. What fell off was the
 * entire vocabulary for writing a PAGE and a PACKAGE. The user asked for a
 * 3D game; the model had no words for the one act that makes one, and spent
 * four passes announcing questions and burning `echo` calls instead. A
 * capability declaration is the one text where a half-truth is worse than a
 * refusal: the model cannot tell a sentence that ended from one that was
 * cut, so it reads the remainder as the whole language.
 */
const MAX_ANNOUNCEMENT = 16_000

/** Retry after a failed attempt over queued input: the first delay, and
 * the wall the doubling stops at (§4). */
const RETRY_BASE_MS = 2000
const RETRY_MAX_MS = 60_000

export type MachineDeps = Readonly<{
  records: RecordStore
  blobs: BlobStore
  llm: Llm
  computer?: Computer
  config: MachineConfig
  observer?: MachineObserver
  /** The diagnostic plane (§10). Composition policy: a machine wired
   * without one says nothing at all. */
  log?: Log
}>

/**
 * Machine (§14): controls scheduling and coordinates Steps. One Machine
 * instance runs at most one Step per Head at a time; the persisted
 * tip-and-epoch compare-and-set remains the correctness fence, the runtime
 * scheduler is only the local efficiency guard (§4).
 */
export class Machine {
  private readonly deps: MachineDeps
  private readonly capabilities: Capabilities
  private readonly table: SystoolTable
  private readonly processes: ProcessManager
  private readonly engine: StepEngine
  private readonly log: Logger
  /** The live Heads: one runtime per Head this Machine is doing anything
   * for. An entry appears when a Head is woken and is forgotten when it is
   * spent — the map is a working set, never a census. */
  private readonly live = new Map<HeadName, HeadRuntime>()
  /** Surface announcements, by surface name (§7). Runtime, never durable. */
  private readonly announcements = new Map<string, string>()
  private stopped = false

  constructor(deps: MachineDeps) {
    this.deps = deps
    const log = deps.log ?? nullLog
    // The scheduler's own channel: who is running, who is owed a retry,
    // who was woken and by what. Every silence bug this machine has had
    // was a question this channel answers.
    this.log = log.channel("machine.scheduler")
    this.capabilities = { computer: deps.computer !== undefined }
    this.table = new SystoolTable(this.capabilities)
    this.processes = new ProcessManager(deps.computer)
    // Every report the engine makes lands on the live Head it is about; a
    // report for a Head this Machine no longer runs is nobody's register.
    const observe: MachineObserver = (event) => {
      // A fault may be about no Head at all; every other report names one.
      if (event.head !== undefined) this.live.get(event.head)?.report(event)
      deps.observer?.(event)
    }
    this.engine = new StepEngine({
      records: deps.records,
      blobs: deps.blobs,
      llm: deps.llm,
      table: this.table,
      processes: this.processes,
      capabilities: this.capabilities,
      config: deps.config,
      observer: observe,
      log,
      onWake: (head) => this.wake(head),
      environment: () => this.environment(),
    })
  }

  /**
   * Environment ingress (§7, §10): a driving surface states what it is and
   * what it can render, and that statement stands in every context beside
   * the systool contracts. Runtime only — the same family as capabilities
   * and the model config: composition-supplied facts about the world this
   * machine is wired into, never portable graph state. A restart forgets
   * them and every surface re-announces when it attaches, so the record
   * never carries a claim about hardware that has since gone away.
   */
  announce(surface: string, statement: string): void {
    const clean = this.clean(statement)
    if (clean.length > MAX_ANNOUNCEMENT) {
      this.log.error("surface statement refused", { surface, characters: clean.length, limit: MAX_ANNOUNCEMENT })
      throw fault("surface_statement_too_long", {
        surface,
        characters: clean.length,
        limit: MAX_ANNOUNCEMENT,
        observed: "nothing was published: the machine holds whatever this surface stated before",
        mend: "state what this surface RENDERS and how an act returns; a statement is a fact about the world, not a manual",
      })
    }
    this.log.info("surface", { surface, ...(clean === "" ? { detached: true } : { characters: clean.length }) })
    if (clean === "") this.announcements.delete(surface)
    else this.announcements.set(surface, clean)
  }

  /** Every standing announcement, ordered by surface name. */
  environment(): readonly string[] {
    return [...this.announcements.keys()].sort().map((name) => this.announcements.get(name)!)
  }

  /** Boot or reconcile the seed, then recover and schedule (§10, §9). */
  async start(seed: SeedContent): Promise<void> {
    await boot(this.deps.records, this.table, seed)
    const recovered = await recover(this.deps.records)
    this.log.info("started", { head: seed.head, computer: this.capabilities.computer, resumed: recovered.schedule.length })
    for (const head of recovered.schedule) this.wake(head)
  }

  /** The live Head, created on demand: the Machine is doing something for
   * it from this moment until it is spent. */
  private runtimeOf(head: HeadName): HeadRuntime {
    const standing = this.live.get(head)
    if (standing !== undefined) return standing
    const fresh = new HeadRuntime(head)
    this.live.set(head, fresh)
    return fresh
  }

  /** Mark a Head runnable and pump it. Safe to call at any time. */
  wake(head: HeadName): void {
    if (this.stopped) return
    const runtime = this.runtimeOf(head)
    this.log.debug("wake", { head, running: runtime.isRunning })
    runtime.mark()
    this.pump(runtime)
  }

  private pump(runtime: HeadRuntime): void {
    if (runtime.isRunning) return
    if (!runtime.isMarked) return
    const head = runtime.name
    const run = (async () => {
      /** The previous pass of this loop asked to continue: the work it
       * settled is unanswered until another pass reads it. */
      let continuing = false
      while (!this.stopped && runtime.claim()) {
        // Every Step runs behind its own fence, so interrupt can actually
        // reach the stream and the running calls — not only the durable
        // epoch bump; opening it is also the PASS BOUNDARY that clears the
        // preview registers.
        let result
        const began = Date.now()
        const signal = runtime.begin()
        try {
          result = await this.engine.runStep(head, signal)
        } finally {
          runtime.end()
        }
        this.log.info("step", () => ({
          head,
          ms: Date.now() - began,
          ran: result!.ran,
          ...(result!.continueSelf ? { continues: true } : {}),
          ...(result!.failed === true ? { failed: true } : {}),
          ...(result!.wake.length > 0 ? { wakes: result!.wake } : {}),
        }))
        for (const other of result.wake) this.wake(other)
        if (result.continueSelf) runtime.mark()
        if (result.ran) runtime.settled()
        if (!result.ran) {
          if (result.failed === true) await this.armRetry(runtime, continuing, result.fault)
          break
        }
        continuing = result.continueSelf
      }
    })()
      .catch((error) => {
        // The loop itself died — the one failure no Step can report.
        this.log.error("loop failed", { head, error: error instanceof Error ? error : String(error) })
        this.deps.observer?.({ kind: "fault", head, fault: asFault(error, "scheduler_failed") })
      })
      .finally(() => {
        runtime.release()
        // The registers never outlive their loop, whatever path ended it.
        runtime.clear()
        // Late marks between loop exit and cleanup re-enter here.
        if (runtime.isMarked) this.pump(runtime)
        // A Head with nothing running, nothing marked and no debt is
        // forgotten: the working set stays the size of the work.
        else if (runtime.isSpent) this.live.delete(head)
      })
    runtime.hold(run)
  }

  /**
   * A failed attempt over queued input is retried (§4). A Step that dies
   * on a transient error settles nothing, and the input it was woken for
   * still stands in the FIFO: without this the machine reports itself idle
   * and healthy while an accepted input is never answered — a live tape
   * left the user's message queued forever after one provider failure.
   *
   * The delay doubles while failures continue and resets on the first Step
   * that settles, so a broken provider costs a slow retry instead of a hot
   * loop. Only a non-empty queue arms it: a failure with nothing queued is
   * reported and stays quiet until the next input arrives.
   */
  private async armRetry(runtime: HeadRuntime, continuing: boolean, fault?: Fault): Promise<void> {
    if (this.stopped) return
    const head = runtime.name
    const state = await this.head(head)
    // A failed attempt is owed another one when there is WORK behind it —
    // input standing in the queue, or a continuation the machine itself
    // asked for. A continuation after a tool result carries no queued
    // input at all, and a live tape lost a whole task to that gap: the
    // result settled, the pass came back empty, and nothing ever came for
    // it. A Head woken with nothing owed still stays quiet.
    if (state === undefined || state.status !== "open") {
      this.log.debug("retry declined", { head, status: state?.status ?? "unknown" })
      return
    }
    // The work this attempt owed: input standing in the queue, a
    // continuation the machine itself asked for, or the debt a previous
    // rung of this same ladder was already climbing for. A Head woken with
    // nothing owed stays quiet, whatever fails on it.
    const owed = state.inputQueue.length > 0 || continuing || runtime.owed
    if (!owed) {
      // Nothing is owed: the machine going quiet here is the LAW, and the
      // line says so — a quiet machine with a queued message is the bug
      // this channel exists to tell apart from it.
      this.log.debug("retry not owed", { head, queued: state.inputQueue.length, continuing })
      return
    }
    // A SECOND failure over the SAME window is not a retry, it is a
    // repetition. The first is a hiccup and costs a delay; after that the
    // machine must change the window or stop pretending — a live tape
    // burned five minutes on a model reasoning without producing anything
    // and then ran the identical request again, which could only end the
    // identical way while the user watched a spinner. So the fault becomes
    // ordinary input: the next pass sees what happened to the last one and
    // can take a different step.
    // AND A FAILURE THE WINDOW ITSELF DETERMINES IS A REPETITION FROM THE
    // FIRST. The silent retry absorbs a wire hiccup — but llm_no_progress
    // is no hiccup: the stream was alive and the window is what kept it
    // producing nothing, so the unchanged rerun ends the same way by
    // construction. A live tape paid a second 135-second attempt to prove
    // it (39.8k then 39.6k reasoned characters, zero output, twice).
    // The report is ordinary input, and the queue holds ONE copy of it by
    // the enqueue law: the same lesson re-told while the first waits is
    // coalesced in core, not counted here. Once it LANDS and the pass over
    // it fails again, telling again is a new fact.
    const taught = fault !== undefined && (runtime.owed || fault.code === "llm_no_progress")
    if (taught) await this.tellFault(head, fault, runtime.owed)
    const delay = runtime.nextDelay(this.deps.config.retryBaseMs ?? RETRY_BASE_MS, RETRY_MAX_MS)
    this.log.warn("retry armed", { head, delayMs: delay, queued: state.inputQueue.length, continuing, ...(taught ? { taught: fault.code } : {}) })
    runtime.arm(delay, owed, () => this.wake(head))
  }

  /** The failure the last attempt died on, as ordinary input: the machine
   * states what happened and the one act that can change it, and says
   * nothing about why — it judges no prose and guesses no cause (§13).
   * The observed line is TRUE for the case that earned it: a repetition
   * says the rerun already happened; a first window-determined failure
   * says why no bare rerun will. */
  private async tellFault(head: HeadName, fault: Fault, repeated: boolean): Promise<void> {
    const report = messageBlock(
      {
        role: "user",
        parts: [
          {
            kind: "json",
            value: {
              fault: fault as unknown as JsonValue,
              observed: repeated
                ? "the pass before this one died without settling anything, and the machine ran the same window again with the same ending; your input is still standing unanswered"
                : "the pass before this one stayed alive without settling anything until the machine stopped it; rerunning the same window unchanged could only end the same way, so it is told here instead; your input is still standing unanswered",
              mend: "take a SMALLER first step in this pass — settle something, however partial, rather than composing the whole answer before producing a character",
            },
          },
        ],
      },
      machineProvenance("retry"),
      undefined,
    )
    await this.deps.records.commit({
      blocks: [report],
      applyRefs: [],
      headChanges: [{ kind: "enqueue", name: head, blocks: [report.id] }],
    })
  }

  /** The activity register read (§7): busy comes from the scheduler's own
   * maps, phase from the engine's reports — the machine is the single
   * source of truth for "is a Step running on this Head". */
  activityOf(name: HeadName): HeadActivity {
    return this.live.get(name)?.activity() ?? { busy: false }
  }

  /** Wait for all in-flight Steps to settle (test and shutdown aid). */
  async idle(): Promise<void> {
    for (;;) {
      const loops = [...this.live.values()].filter((runtime) => runtime.isRunning)
      if (loops.length === 0) return
      await Promise.allSettled(loops.map((runtime) => runtime.settling()))
    }
  }

  async stop(): Promise<void> {
    this.log.info("stopping", { live: this.live.size })
    this.stopped = true
    for (const runtime of this.live.values()) runtime.disarm()
    await this.idle()
    this.live.clear()
  }

  /**
   * External adapter ingress (§4): admitted data enters a Head queue
   * directly; no systool call is synthesized. Returns the enqueued BlockId.
   */
  async submit(head: HeadName, text: string, adapter = "user"): Promise<BlockId> {
    // Where every trail starts. An input the machine never answered is the
    // commonest silent failure there is, and it is only recognizable as
    // one if the arrival was said out loud in the first place.
    this.log.info("input", { head, adapter, characters: text.length })
    const block = messageBlock(
      { role: "user", parts: [{ kind: "text", text: this.clean(text) }] },
      adapterProvenance(adapter),
      undefined,
    )
    await this.deps.records.commit({
      blocks: [block],
      applyRefs: [],
      headChanges: [{ kind: "enqueue", name: head, blocks: [block.id] }],
    })
    this.wake(head)
    return block.id
  }

  /** Interruption (§4): a Machine ingress operation, not a systool. The
   * durable fence (epoch bump) commits FIRST, then the in-flight Step's
   * signal trips: the stream and running calls abort, and any settlement
   * racing the abort dies on the epoch fence. */
  async interrupt(head: HeadName, cause?: BlockId): Promise<void> {
    this.log.info("interrupt", { head, running: this.live.get(head)?.isRunning === true, ...(cause !== undefined ? { cause } : {}) })
    await this.deps.records.commit({
      blocks: [],
      applyRefs: [],
      headChanges: [{ kind: "interrupt", name: head, ...(cause !== undefined ? { cause } : {}) }],
    })
    this.live.get(head)?.abort()
    if (cause !== undefined) this.wake(head)
  }

  /** Submit a message and interrupt the running Step in one motion (§4). */
  async submitUrgent(head: HeadName, text: string, adapter = "user"): Promise<BlockId> {
    this.log.info("input", { head, adapter, characters: text.length, urgent: true })
    const block = messageBlock(
      { role: "user", parts: [{ kind: "text", text: this.clean(text) }] },
      adapterProvenance(adapter),
      undefined,
    )
    await this.deps.records.commit({
      blocks: [block],
      applyRefs: [],
      headChanges: [{ kind: "interrupt", name: head, cause: block.id }],
    })
    this.live.get(head)?.abort()
    this.wake(head)
    return block.id
  }

  async head(name: HeadName): Promise<HeadState | undefined> {
    return this.deps.records.getHead(await this.deps.records.snapshot(), name)
  }

  /**
   * A ref's target (§5): the late-binding read a surface needs to know a
   * Head's FACE. `screen/<head>` names the screen that stands for a Head,
   * and re-pointing the ref IS the update — the same law the machine uses
   * for every other name, applied to display.
   */
  async ref(name: string): Promise<BlockId | undefined> {
    const snapshot = await this.deps.records.snapshot()
    try {
      return (await this.deps.records.getRef(snapshot, refNameFrom(name)))?.block
    } catch {
      return undefined
    }
  }

  /**
   * A FILE TREE by its manifest block (§11): the files it holds, and the
   * page a bare screen address opens when the tree wears one. Surfaces ask
   * the machine for this, as they ask it for bytes — a door that learned
   * to read manifests itself would be a second reader of the same shape.
   */
  async tree(
    id: BlockId,
  ): Promise<Readonly<{ entry?: string; files: readonly Readonly<{ path: string; block: BlockId }>[] }> | undefined> {
    const block = await this.block(id)
    const read = block === undefined ? undefined : readTree(block.payload)
    if (read === undefined) return undefined
    const files = [...read.files].map(([path, block]) => ({ path, block: block as BlockId }))
    const entry = screenEntryOf(read.files)
    return entry === undefined ? { files } : { entry, files }
  }

  /** One block by id — a read view for surfaces resolving message references. */
  async block(id: BlockId): Promise<Block | undefined> {
    return this.deps.records.getBlock(await this.deps.records.snapshot(), id)
  }

  /** Blob bytes by blob-BLOCK id — the byte-egress read view (§7). The
   * byte-store key never leaves the machine; surfaces address blocks. */
  async blobBytes(
    id: BlockId,
  ): Promise<Readonly<{ bytes: Bytes; mediaType: string; size: number }> | undefined> {
    const snapshot = await this.deps.records.snapshot()
    const block = await this.deps.records.getBlock(snapshot, id)
    if (block === undefined || block.type !== BLOB_TYPE) return undefined
    const descriptor = decodeBlobPayload(block.payload)
    const bytes = await this.deps.blobs.get(descriptor.blob)
    if (bytes === undefined || bytes.byteLength !== descriptor.size) return undefined
    return { bytes, mediaType: descriptor.mediaType, size: descriptor.size }
  }

  /** Every machine-written TEXT passes the composition redactor (§10). */
  private clean(text: string): string {
    return this.deps.config.redact?.(text) ?? text
  }

  /** UI inspects HeadState through the Machine API (§10). */
  async heads(): Promise<readonly HeadState[]> {
    const snapshot = await this.deps.records.snapshot()
    const all: HeadState[] = []
    for await (const state of this.deps.records.listHeads(snapshot)) all.push(state)
    return all
  }

  /** A bounded first-parent suffix of one Head's trajectory, oldest first —
   * a derived read view; RecordStore remains the source of truth. */
  async trajectory(name: HeadName, limit = 100): Promise<readonly Block[]> {
    const snapshot = await this.deps.records.snapshot()
    const head = await this.deps.records.getHead(snapshot, name)
    if (head === undefined) return []
    const blocks: Block[] = []
    let cursor: BlockId | undefined = head.tip
    while (cursor !== undefined && blocks.length < limit) {
      const block: Block | undefined = await this.deps.records.getBlock(snapshot, cursor)
      if (block === undefined) break
      blocks.push(block)
      cursor = block.parents[0]
    }
    return blocks.reverse()
  }

  /** Byte ingress (§7): one submission = one user message. Optional text
   * plus any number of files; each file lands as a blob block the message
   * names and references, all in one commit and one enqueue. */
  async submitComposite(
    head: HeadName,
    text: string,
    files: readonly Readonly<{ bytes: Bytes; mediaType: string; label: string }>[],
    adapter = "user",
  ): Promise<BlockId> {
    const provenance = adapterProvenance(adapter)
    const parts: JsonValue[] = []
    if (text.trim() !== "") parts.push({ kind: "text", text: this.clean(text) })
    const blobs = new Map<BlockId, Block>()
    for (const file of files) {
      const payload = encodeBlobPayload({
        blob: blobIdForBytes(file.bytes),
        mediaType: file.mediaType,
        size: file.bytes.byteLength,
      })
      const blob = createBlock({ type: BLOB_TYPE, payload, provenance, parents: [] })
      blobs.set(blob.id, blob)
      parts.push({ kind: "text", text: this.clean(`attached file: ${file.label}`) })
      parts.push({ kind: "block", block: blob.id })
      await this.deps.blobs.put(file.bytes)
    }
    if (parts.length === 0) throw asFault(new Error("empty submission"), "submission_empty")
    this.log.info("input", () => ({
      head,
      adapter,
      characters: text.length,
      files: files.map((file) => ({ label: file.label, mediaType: file.mediaType, bytes: file.bytes.byteLength })),
    }))
    const message = messageBlock({ role: "user", parts }, provenance, undefined, [...blobs.keys()])
    await this.deps.records.commit({
      blocks: [...blobs.values(), message],
      applyRefs: [],
      headChanges: [{ kind: "enqueue", name: head, blocks: [message.id] }],
    })
    this.wake(head)
    return message.id
  }

  async submitJson(head: HeadName, value: JsonValue, adapter = "user"): Promise<BlockId> {
    // A surface's own act — a screen event, a pin — enters the same door
    // as words and is worth the same line.
    this.log.info("input", { head, adapter, json: true })
    const block = messageBlock(
      { role: "user", parts: [{ kind: "json", value }] },
      adapterProvenance(adapter),
      undefined,
    )
    await this.deps.records.commit({
      blocks: [block],
      applyRefs: [],
      headChanges: [{ kind: "enqueue", name: head, blocks: [block.id] }],
    })
    this.wake(head)
    return block.id
  }
}
