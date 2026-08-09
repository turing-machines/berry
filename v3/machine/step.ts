import { type JsonValue, isJsonObject } from "../core/json.ts"
import { asFault, isFault } from "../core/fault.ts"
import { type BlockId, type Bytes, blobIdForBytes } from "../core/codec.ts"
import type { HeadName } from "../core/names.ts"
import { type Block, BLOB_TYPE, MESSAGE_TYPE, createBlock } from "../core/block.ts"
import { encodeBlobPayload } from "../core/blob.ts"
import { foldBindingView } from "../core/binding-view.ts"
import type { HeadState } from "../core/head.ts"
import { encodeProcessId } from "../core/process.ts"
import type { HeadChange, RecordStore } from "../ports/record-store.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import type { Llm } from "../ports/llm.ts"
import type { StreamFraming } from "../ports/process-bridge.ts"
import { type Log, type Logger, nullLog } from "../ports/log.ts"
import { ContextComposer, projectToolEntries } from "../aci/context.ts"
import { foldOutput } from "../aci/decode.ts"
import type { DecodedCall, DecodedOutput } from "../aci/types.ts"
import { type PlannedCall, admitCalls } from "./admission.ts"
import { type SystoolTable } from "./systool-table.ts"
import { StepView } from "./step-view.ts"
import { ProcessManager } from "./process-manager.ts"
import { SettleError, type ExecOutcome, type MachineServices } from "./systools/shared.ts"
import { assistantBlock, failedResultBlock, landingBlocks, okResultBlock } from "./changes.ts"
import { derivedToolHead } from "./history.ts"
import {
  type Capabilities,
  type MachineConfig,
  type MachineEvent,
  type MachineObserver,
  adapterProvenance,
  llmProvenance,
  machineProvenance,
} from "./types.ts"
import { CarryStore } from "./carry.ts"
import { Debts } from "./debts.ts"
import { Observation } from "./observation.ts"
import { ProcessDelivery } from "./process-delivery.ts"
import { SettleWords } from "./settle-words.ts"
import { UserTools } from "./user-tools.ts"
import { Fenced, IDLE, type StepResult, failedWith, fencedByOwnHead } from "./turn.ts"

/**
 * THE STEP: the machine settlement around exactly one LLM pass over one
 * captured HeadState (§12) — and the calling convention that settles what
 * the pass emitted.
 *
 * Everything a Step must DECIDE lives here. Everything it must DO lives in
 * the parts it composes: what an interrupted call settles as (`debts`),
 * what becomes of the pass's words (`settle-words`), how a user tool runs
 * (`user-tools`), how a process frame becomes a record
 * (`process-delivery`), and what a watching surface is told
 * (`observation`). Each part states its own law; this file states the two
 * laws that ARE the Step.
 *
 * THE FIRST LAW — THE FENCE. Every commit carries the tip and epoch this
 * Step captured. If either moved, a newer epoch or another Machine owns
 * the Head, and this Step stops SILENTLY: a lost fence is the machine's
 * own act, not a failure to report.
 *
 * THE SECOND LAW — THE ORDER. A systool is a barrier: it settles before
 * anything after it is dispatched, because the next call may address what
 * it just named. Consecutive user tools fan out, and their results settle
 * in EMISSION order, so a window always reads as the model wrote it.
 *
 * And one ending, stated once: a pass that produced NOTHING is not a
 * lawful ending on any Head — the work that woke it still stands.
 */
export type StepEngineDeps = Readonly<{
  records: RecordStore
  blobs: BlobStore
  llm: Llm
  table: SystoolTable
  processes: ProcessManager
  capabilities: Capabilities
  config: MachineConfig
  observer?: MachineObserver
  /** Scheduler callback: a Head gained input outside a Step result. */
  onWake: (head: HeadName) => void
  /** Standing statements of the surfaces attached right now (§7): what
   * renders them and what they can draw. Runtime, never durable. */
  environment?: () => readonly string[]
  /** The diagnostic plane (§10): the parts this engine composes each name
   * their own channel off it. */
  log?: Log
}>

/** The dispatched call's tool name, for the observation channel. */
const toolOf = (call: PlannedCall): string => {
  const payload = call.block.payload as { [k: string]: JsonValue }
  return typeof payload["tool"] === "string" ? payload["tool"] : "tool"
}

export class StepEngine implements MachineServices {
  private readonly deps: StepEngineDeps
  private readonly debts: Debts
  /** The continuation carry between the passes of one turn (§7): runtime
   * memory keyed by minted call ids, never a block. */
  private readonly carries = new CarryStore()
  private readonly watcher: Observation
  private readonly delivery: ProcessDelivery
  private readonly words: SettleWords
  private readonly tools: UserTools
  private readonly log: Logger

  constructor(deps: StepEngineDeps) {
    this.deps = deps
    const log = deps.log ?? nullLog
    this.log = log.channel("machine.step")
    const storeBlob = (bytes: Bytes, mediaType: string): Promise<Block> => this.storeBlob(bytes, mediaType)
    const clean = (text: string): string => this.clean(text)
    this.debts = new Debts({ records: deps.records })
    this.watcher = new Observation({ emit: (event) => this.emit(event) })
    this.delivery = new ProcessDelivery({ records: deps.records, storeBlob, clean, onWake: deps.onWake })
    this.words = new SettleWords({ records: deps.records, storeBlob, clean })
    this.tools = new UserTools({
      records: deps.records,
      blobs: deps.blobs,
      processes: deps.processes,
      delivery: this.delivery,
      config: deps.config,
      // Inverted, never a back-import: the LLM road drives a temporary
      // Head by running Steps on it.
      step: (head, signal) => this.runStep(head, signal),
      currentHead: (name) => this.currentHead(name),
      log,
    })
  }

  private emit(event: MachineEvent): void {
    this.deps.observer?.(event)
  }

  /** The fence was tripped: this pass is withdrawn. A withdrawal is the
   * machine's own act — an interrupt IS the answer — so it settles nothing,
   * reports no fault, and is owed no retry. */
  private withdrawn(head: HeadName): StepResult {
    this.emit({ kind: "status", head, status: "idle" })
    return IDLE
  }

  /** BlobStore write precedes the RecordStore commit (§3 storage law 11). */
  private async storeBlob(bytes: Bytes, mediaType: string): Promise<Block> {
    const block = createBlock({
      type: BLOB_TYPE,
      payload: encodeBlobPayload({ blob: blobIdForBytes(bytes), mediaType, size: bytes.byteLength }),
      provenance: machineProvenance("blob"),
      parents: [],
    })
    await this.deps.blobs.put(bytes)
    return block
  }

  /** Every machine-written TEXT passes the composition redactor (§10). */
  private clean(text: string): string {
    return this.deps.config.redact?.(text) ?? text
  }

  private async currentHead(name: HeadName): Promise<HeadState | undefined> {
    return this.deps.records.getHead(await this.deps.records.snapshot(), name)
  }

  /** A systool's own launch of a standing process: the persistent delivery,
   * reached through the same frame translation every process takes (§7). */
  async launchPersistent(
    head: HeadName,
    call: BlockId,
    program: Bytes,
    args: readonly string[],
    framing: StreamFraming = "lines",
    artifactType?: string,
  ): Promise<string> {
    const pid = encodeProcessId(head, call)
    const sink = this.delivery.persistent(head, call, pid, artifactType)
    await this.deps.processes.launch(pid, program, args, this.deps.config.bridgeFactory?.(framing), sink)
    return pid
  }

  // ------------------------------------------------------------- the fence

  /**
   * One result, committed against the fence this Step captured. Every
   * settlement goes through here, so the tip and epoch are checked in one
   * place and a lost fence becomes a silent stop in one place.
   */
  private async commitResult(
    head: HeadState,
    tip: BlockId,
    result: Block,
    outcome: Readonly<{
      preBlocks?: readonly Block[]
      applyRefs?: readonly BlockId[]
      headChanges?: readonly HeadChange[]
      close?: boolean
    }>,
    view: StepView,
  ): Promise<BlockId> {
    const blocks = [...(outcome.preBlocks ?? []), result]
    const changes: HeadChange[] = [
      {
        kind: "advance",
        name: head.name,
        expectedTip: tip,
        expectedEpoch: head.epoch,
        nextTip: result.id,
        dequeueCount: 0,
        ...(outcome.close === true ? { close: true as const } : {}),
      },
      ...(outcome.headChanges ?? []),
    ]
    try {
      await this.deps.records.commit({ blocks, applyRefs: outcome.applyRefs ?? [], headChanges: changes })
    } catch (error) {
      if (
        isFault(error) &&
        (error.fault.code === "head_conflict" || error.fault.code === "head_closed") &&
        fencedByOwnHead(error.fault.detail, head.name)
      ) {
        throw new Fenced()
      }
      throw error
    }
    for (const block of blocks) view.addBlock(block)
    this.emit({ kind: "committed", head: head.name, tip: result.id })
    return result.id
  }

  /** The settlement commit: the pass's own blocks, its landed input, and
   * the Head advanced past both — atomic, against the same fence. */
  private async commitSettlement(
    headName: HeadName,
    head: HeadState,
    blocks: readonly Block[],
    tip: BlockId,
    dequeueCount: number,
  ): Promise<void> {
    try {
      await this.deps.records.commit({
        blocks,
        applyRefs: [],
        headChanges: [
          {
            kind: "advance",
            name: headName,
            expectedTip: head.tip,
            expectedEpoch: head.epoch,
            nextTip: tip,
            dequeueCount,
          },
        ],
      })
    } catch (error) {
      if (isFault(error) && (error.fault.code === "head_conflict" || error.fault.code === "head_closed")) {
        throw new Fenced()
      }
      throw error
    }
    this.emit({ kind: "committed", head: headName, tip })
  }

  // ------------------------------------------------------------- the order

  private async executeCalls(
    view: StepView,
    head: HeadState,
    startTip: BlockId,
    planned: readonly PlannedCall[],
    signal: AbortSignal,
  ): Promise<Readonly<{ tip: BlockId; wake: readonly HeadName[]; closed: boolean }>> {
    let tip = startTip
    const wake: HeadName[] = []
    let index = 0
    while (index < planned.length) {
      if (signal.aborted) throw new Fenced()
      const call = planned[index]!

      if (call.kind === "user") {
        const batch: (PlannedCall & { kind: "user" })[] = []
        while (index < planned.length && planned[index]!.kind === "user") {
          batch.push(planned[index] as PlannedCall & { kind: "user" })
          index += 1
        }
        const calls = this.log.child({ head: head.name })
        const settled = await Promise.all(
          batch.map(async (userCall) => {
            const tool = toolOf(userCall)
            const began = Date.now()
            calls.info("call", { tool, kind: "user" })
            this.emit({ kind: "status", head: head.name, status: "tool", tool })
            try {
              const outcome = await this.tools.run(view, head, userCall, signal)
              calls.info("call ok", { tool, ms: Date.now() - began })
              return { userCall, outcome, error: undefined }
            } catch (error) {
              // A failed call is ordinary — the model reads the result and
              // mends. What is NOT ordinary is nobody outside knowing which
              // tool it was and how long it burned before failing.
              calls.warn("call failed", {
                tool,
                ms: Date.now() - began,
                error: error instanceof Error ? error : String(error),
              })
              return { userCall, outcome: undefined, error }
            }
          }),
        )
        for (const { userCall, outcome, error } of settled) {
          if (outcome !== undefined) {
            const result = okResultBlock(tip, userCall.block.id, outcome.extension, outcome.required)
            tip = await this.commitResult(head, tip, result, { headChanges: outcome.closes }, view)
            continue
          }
          const settle =
            error instanceof SettleError ? error : new SettleError("fault", asFault(error, "tool_failed"))
          const closes = await this.closeTempHead(userCall.block.id)
          const result = failedResultBlock(
            tip,
            userCall.block.id,
            settle.status,
            settle.fault,
            settle.parts,
            settle.required,
          )
          tip = await this.commitResult(head, tip, result, { headChanges: closes }, view)
        }
        continue
      }

      index += 1
      if (call.kind === "rejected") {
        // The terminal result derives from the immutable admission fault
        // and is never replaced with a generic error (§3).
        const payload = call.block.payload as { [k: string]: JsonValue }
        const storedFault = payload["fault"] as { code: string; detail?: JsonValue }
        const result = failedResultBlock(tip, call.block.id, "fault", storedFault)
        tip = await this.commitResult(head, tip, result, {}, view)
        continue
      }

      // Systool barrier.
      const payload = call.block.payload as { [k: string]: JsonValue }
      const systool = toolOf(call)
      const systoolBegan = Date.now()
      this.log.info("call", { head: head.name, tool: systool, kind: "systool" })
      this.emit({ kind: "status", head: head.name, status: "tool", tool: systool })
      try {
        const outcome: ExecOutcome = await call.def.execute({
          view,
          head: head.name,
          tip,
          call: {
            id: call.block.id,
            tool: String(payload["tool"]),
            input: payload["input"] as JsonValue,
            targets: (payload["targets"] ?? {}) as { [k: string]: BlockId },
          },
          signal,
          processes: this.deps.processes,
          blobs: this.deps.blobs,
          capabilities: this.deps.capabilities,
          config: this.deps.config,
          services: this,
        })
        wake.push(...(outcome.wake ?? []))

        if (outcome.selfClose === true) {
          // Self-close: this result commits IN the closing transaction, and
          // every call after it is terminalized in the same one (§4, §10).
          const blocks: Block[] = []
          const result = okResultBlock(tip, call.block.id, outcome.extension)
          blocks.push(result)
          let closingTip = result.id
          for (let rest = index; rest < planned.length; rest++) {
            const terminal = failedResultBlock(closingTip, planned[rest]!.block.id, "cancelled", {
              code: "head_closing",
              detail: { head: head.name },
            })
            blocks.push(terminal)
            closingTip = terminal.id
          }
          await this.deps.records.commit({
            blocks,
            applyRefs: [],
            headChanges: [
              {
                kind: "advance",
                name: head.name,
                expectedTip: tip,
                expectedEpoch: head.epoch,
                nextTip: closingTip,
                dequeueCount: 0,
                close: true,
              },
            ],
          })
          this.emit({ kind: "committed", head: head.name, tip: closingTip })
          return { tip: closingTip, wake, closed: true }
        }

        const result = okResultBlock(tip, call.block.id, outcome.extension, outcome.requiredParents ?? [])
        tip = await this.commitResult(
          head,
          tip,
          result,
          {
            ...(outcome.preBlocks !== undefined ? { preBlocks: outcome.preBlocks } : {}),
            ...(outcome.applyRefsSelf === true ? { applyRefs: [result.id] } : {}),
            ...(outcome.headChanges !== undefined ? { headChanges: outcome.headChanges } : {}),
          },
          view,
        )
        this.log.info("call ok", { head: head.name, tool: systool, ms: Date.now() - systoolBegan })
      } catch (error) {
        if (error instanceof Fenced) throw error
        const settle =
          error instanceof SettleError ? error : new SettleError("fault", asFault(error, "systool_failed"))
        this.log.warn("call failed", {
          head: head.name,
          tool: systool,
          ms: Date.now() - systoolBegan,
          status: settle.status,
          code: settle.fault.code,
        })
        const result = failedResultBlock(tip, call.block.id, settle.status, settle.fault)
        tip = await this.commitResult(head, tip, result, {}, view)
      }
    }
    return { tip, wake, closed: false }
  }

  private async closeTempHead(callId: BlockId): Promise<readonly HeadChange[]> {
    const name = derivedToolHead(callId)
    const state = await this.currentHead(name)
    if (state === undefined || state.status === "closed") return []
    return [{ kind: "close", name, expectedEpoch: state.epoch }]
  }

  // ----------------------------------------------------- the dispatch turn

  /**
   * The acts in this Head's queue that ASK FOR A TOOL (§7). A screen event
   * whose JSON names `call` is a request to run that user tool: the screen
   * dispatches it and the model spends no pass at all.
   *
   * One input that is not a dispatch makes the whole turn the model's: a
   * batch is answered once, and half a batch answered by the machine would
   * hide the rest from the pass that must read it.
   */
  private async surfaceCallsOf(view: StepView, queued: readonly BlockId[]): Promise<readonly DecodedCall[]> {
    const calls: DecodedCall[] = []
    for (const id of queued) {
      const block = await view.getBlock(id)
      if (block === undefined || block.type !== MESSAGE_TYPE) return []
      const provenance = block.provenance
      const fromScreen =
        provenance.kind === "adapter" && isJsonObject(provenance.data) && provenance.data["adapter"] === "screen"
      if (!fromScreen || !isJsonObject(block.payload)) return []
      const parts = block.payload["parts"]
      let call: DecodedCall | undefined
      if (Array.isArray(parts)) {
        for (const part of parts) {
          if (!isJsonObject(part) || part["kind"] !== "json" || !isJsonObject(part["value"])) continue
          const event = part["value"]["event"]
          if (!isJsonObject(event) || typeof event["call"] !== "string" || event["call"] === "") continue
          // THE ACT RIDES INTO THE CALL. The screen a card stands on is
          // minted when its message settles — after the model wrote the
          // args — so a tool asked to write back into that card could
          // never be told which one by the author. The machine knows: it
          // is the act's own screen, and it wins over an arg of the same
          // name, because the act is what actually happened.
          const named = part["value"]["screen"]
          const screen = isJsonObject(named) && typeof named["block"] === "string" ? named["block"] : undefined
          const args = isJsonObject(event["args"]) ? event["args"] : {}
          const { args: _asked, call: _named, ...act } = event
          call = { tool: event["call"], input: { ...args, ...(screen !== undefined ? { screen } : {}), event: act } }
        }
      }
      if (call === undefined) return []
      calls.push(call)
    }
    return calls
  }

  /**
   * A turn the model never spends (§7). The acts land, their tools run,
   * and the call and result blocks ARE the record of what happened. The
   * model wakes only if something faulted — an unseen result is the next
   * turn's input, so the repair pass reads the fault in view.
   */
  private async runDispatch(
    headName: HeadName,
    head: HeadState,
    view: StepView,
    prepared: readonly Block[],
    calls: readonly DecodedCall[],
    signal: AbortSignal,
  ): Promise<StepResult> {
    const blocks: Block[] = [...prepared]
    let tip = prepared.length > 0 ? prepared[prepared.length - 1]!.id : head.tip
    const bindings = await foldBindingView(view.getBlock, head.tip)
    const projected = projectToolEntries(bindings, this.deps.table.contracts())
    const admission = await admitCalls(
      {
        view,
        head: headName,
        capabilities: this.deps.capabilities,
        processes: this.deps.processes,
        table: this.deps.table,
        entries: projected.entries,
        assistant: undefined,
        provenance: adapterProvenance("screen"),
        by: "surface",
      },
      calls,
      tip,
      this.deps.config.maxCallsPerPass,
    )
    blocks.push(...admission.blocks)
    tip = admission.tip
    await this.commitSettlement(headName, head, blocks, tip, head.inputQueue.length)

    const afterSettle: HeadState = { ...head, tip, inputQueue: [] }
    const executed = await this.executeCalls(view, afterSettle, tip, admission.planned, signal)
    this.emit({ kind: "status", head: headName, status: "idle" })
    // A refused act is not silence: the model takes the next turn with the
    // fault standing in its window.
    const refused = admission.planned.some((call) => call.kind === "rejected")
    const queueTail = (await this.currentHead(headName))?.inputQueue.length ?? 0
    return {
      ran: true,
      wake: executed.wake,
      continueSelf: !executed.closed && (refused || queueTail > 0),
      assistant: undefined,
      calls: admission.planned.length,
    }
  }

  // --------------------------------------------------------------- the Step

  async runStep(headName: HeadName, outerSignal?: AbortSignal): Promise<StepResult> {
    const log = this.log.child({ head: headName })
    const snapshot = await this.deps.records.snapshot()
    let head = await this.deps.records.getHead(snapshot, headName)
    if (head === undefined || head.status !== "open") {
      // A Step that declines to run is the machine looking idle for a
      // REASON, and the reason is the only thing worth saying about it.
      log.debug("declined", { status: head?.status ?? "unknown" })
      return IDLE
    }

    const view = new StepView(this.deps.records, this.deps.blobs, snapshot)
    const controller = new AbortController()
    const signal = controller.signal
    const forwardAbort = (): void => controller.abort()
    outerSignal?.addEventListener("abort", forwardAbort, { once: true })

    try {
      // Debts first: nothing is composed over a window that still shows an
      // unanswered call (§4, §9).
      head = await this.debts.settle(head, view)

      const prefix = head.inputQueue
      const prepared = landingBlocks(head.tip, prefix)
      for (const block of prepared) view.addBlock(block)

      // Acts that ask for a tool run WITHOUT a pass (§7).
      const dispatch = await this.surfaceCallsOf(view, prefix)
      if (dispatch.length > 0) {
        log.info("dispatch", { calls: dispatch.map((call) => call.tool) })
        return await this.runDispatch(headName, head, view, prepared, dispatch, signal)
      }

      const bindings = await foldBindingView(view.getBlock, head.tip)
      const environment = this.deps.environment?.() ?? []
      const composed = await new ContextComposer(view).compose({
        tip: head.tip,
        prepared,
        bindings,
        systools: this.deps.table.contracts(),
        ...(environment.length > 0 ? { environment } : {}),
        ...(this.deps.config.maxWindowBlocks !== undefined
          ? { maxWindowBlocks: this.deps.config.maxWindowBlocks }
          : {}),
      })
      const config = composed.config ?? this.deps.config.llm

      const passBegan = Date.now()
      this.emit({ kind: "status", head: headName, status: "generating" })
      let decoded: DecodedOutput
      try {
        // The recomposed window carries each known call's continuation
        // state back to the adapter that produced it (§7).
        const events = this.deps.llm.generate(config, this.carries.attach(composed.context), signal)
        decoded = await foldOutput(this.watcher.watch(headName, events))
      } catch (error) {
        if (signal.aborted) return this.withdrawn(headName)
        const failure = asFault(error, "llm_failed")
        log.error("pass failed", { ms: Date.now() - passBegan, error: error instanceof Error ? error : String(error) })
        this.emit({ kind: "fault", head: headName, fault: failure })
        this.emit({ kind: "status", head: headName, status: "idle" })
        return failedWith(failure)
      }
      // AN INTERRUPTED PASS IS NEVER A FAILURE, and the fence is asked
      // BEFORE anything is judged. An aborted stream does not always throw:
      // it can simply end, and then a cancelled pass reads exactly like a
      // pass that produced nothing. A live tape charged the user for
      // pressing stop three times over — a fault in the notice bar, a
      // retry that ran the very work they had just stopped, and the
      // machine's report of that retry printed into the chat.
      if (signal.aborted) return this.withdrawn(headName)
      if (decoded.pieces.length === 0 && decoded.calls.length === 0) {
        // A pass that produced NOTHING is not a lawful ending (§9). The
        // work that woke this Head still stands — a tool result nobody
        // answered, a message nobody replied to — and reading the empty
        // completion as "nothing to do" put a live Head to sleep over a
        // task it had promised. The callee's law is the root's law too.
        const empty = { code: "llm_empty_output", detail: { model: config.model.model } }
        log.error("empty pass", { ms: Date.now() - passBegan, model: config.model.model })
        this.emit({ kind: "fault", head: headName, fault: empty })
        this.emit({ kind: "status", head: headName, status: "idle" })
        return failedWith(empty)
      }

      // The pass's words become parts, bytes and packages; its calls become
      // admitted call blocks. Both settle in ONE commit with the landing.
      const settled = await this.words.settle(decoded.pieces)
      const blocks: Block[] = [...prepared, ...settled.blocks]
      for (const block of settled.blocks) view.addBlock(block)
      let tip = prepared.length > 0 ? prepared[prepared.length - 1]!.id : head.tip
      let assistant: Block | undefined
      if (settled.parts.length > 0) {
        assistant = assistantBlock(tip, settled.parts, llmProvenance(config))
        blocks.push(assistant)
        view.addBlock(assistant)
        tip = assistant.id
      }

      const projected = projectToolEntries(bindings, this.deps.table.contracts())
      const admission = await admitCalls(
        {
          view,
          head: headName,
          capabilities: this.deps.capabilities,
          processes: this.deps.processes,
          table: this.deps.table,
          entries: projected.entries,
          assistant: assistant?.id,
          provenance: llmProvenance(config),
        },
        decoded.calls,
        tip,
        this.deps.config.maxCallsPerPass,
      )
      blocks.push(...admission.blocks)
      tip = admission.tip
      if (decoded.carry !== undefined && admission.planned.length > 0) {
        this.carries.remember(
          admission.planned.map((call) => call.block.id),
          decoded.carry,
        )
      }
      log.info("settled", () => ({
        parts: settled.parts.length,
        blocks: blocks.length,
        admitted: admission.planned.length,
        ...(settled.unreadable.length > 0 ? { unreadable: settled.unreadable.length } : {}),
        ...(settled.dangling.length > 0 ? { dangling: settled.dangling.length } : {}),
        ...(settled.misdeclared.length > 0 ? { misdeclared: settled.misdeclared } : {}),
        ...(settled.unbacked.length > 0 ? { unbacked: settled.unbacked.length } : {}),
      }))
      await this.commitSettlement(headName, head, blocks, tip, prefix.length)

      // The reports ride back as ordinary input: the next window holds each
      // fault beside the message that carried it.
      if (assistant !== undefined) await this.words.report(headName, assistant.id, settled)

      const afterSettle: HeadState = { ...head, tip, inputQueue: head.inputQueue.slice(prefix.length) }
      const executed = await this.executeCalls(view, afterSettle, tip, admission.planned, signal)
      this.emit({ kind: "status", head: headName, status: "idle" })

      // A committed tool_result on an open Head schedules the continuation
      // that includes it (§15 law 20).
      const queueTail = (await this.currentHead(headName))?.inputQueue.length ?? 0
      return {
        ran: true,
        wake: executed.wake,
        continueSelf: !executed.closed && (admission.planned.length > 0 || queueTail > 0),
        assistant: assistant?.id,
        calls: admission.planned.length,
      }
    } catch (error) {
      if (error instanceof Fenced) {
        // Another Machine or a newer epoch owns this Head: lawful, silent
        // on the record — but never silent to the operator, who would
        // otherwise watch a Step vanish.
        log.debug("fenced")
        this.emit({ kind: "status", head: headName, status: "idle" })
        return IDLE
      }
      const failure = asFault(error, "step_failed")
      log.error("step failed", { error: error instanceof Error ? error : String(error) })
      this.emit({ kind: "fault", head: headName, fault: failure })
      this.emit({ kind: "status", head: headName, status: "idle" })
      return failedWith(failure)
    } finally {
      outerSignal?.removeEventListener("abort", forwardAbort)
    }
  }
}
