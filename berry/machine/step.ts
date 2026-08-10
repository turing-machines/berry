import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { asFault, isFault } from "../core/fault.ts"
import { fault } from "../core/fault.ts"
import type { BlobId, BlockId, Bytes } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { BLOB_TYPE, Block as BlockClass, MESSAGE_TYPE } from "../core/block.ts"
import { decodeBlobRecord } from "../core/blob.ts"
import type { HeadName } from "../core/names.ts"
import { toolNameFrom } from "../core/names.ts"
import type { HeadState } from "../core/head.ts"
import type { HeadChange } from "../core/store-model.ts"
import { decodeMessage, scrubObservedToolText } from "../core/message.ts"
import type { ToolCall, ToolTargets } from "../core/message.ts"
import { exposedBlockIds } from "../core/graph.ts"
import { foldBindingView, WINDOW_AFTER_KEY, classifyKey, inCanonicalKeyOrder } from "../core/binding-view.ts"
import { foldWindow } from "../core/window.ts"
import type { WindowBudget } from "../core/window.ts"
import type { RecordSnapshot, RecordStore } from "../ports/record-store.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import type { MediaPart, Model, ModelConfig, ModelContext, ModelEvent, WindowMessage } from "../ports/model.ts"
import { bytesToBase64, mediaAccepted } from "../ports/model.ts"
import type { Log, Redactor } from "../ports/log.ts"
import { redactJson, SILENT } from "../ports/log.ts"
import { composeBrief, composeContext, projectPrefix } from "../mmi/context.ts"
import type { SurfaceStatement } from "../mmi/context.ts"
import { exposedMediaDescriptors, projectParts, renderResult } from "../mmi/result-render.ts"
import { foldPass } from "../mmi/decode.ts"
import { StepView } from "./step-view.ts"
import { Head } from "./head.ts"
import { Carries } from "./carries.ts"
import { admitSystoolCall, admitUserCall, readModelConfigValue } from "./admission.ts"
import { pointedInputFault } from "./input-hints.ts"
import type { ToolEntry } from "../core/contracts.ts"
import type { SystoolTable } from "./systool-table.ts"
import type { SystoolHandler } from "./systools.ts"
import { machineProvenance, settledPayload } from "./systools.ts"
import type { SettledCall } from "./settlement.ts"
import { composeCallSettlement } from "./settlement.ts"
import type { UserToolOutcome } from "./user-tools.ts"
import { closeStrandedCallee, runUserTool } from "./user-tools.ts"
import { runComputerTool } from "./computer-tool.ts"
import type { ProcessManager } from "./process-manager.ts"
import { routeOf } from "./materialize.ts"
import type { Walls } from "./walls.ts"
import { wallEvents } from "./walls.ts"

export type StepParts = Readonly<{
  records: RecordStore
  blobs: BlobStore
  model: Model
  config: ModelConfig
  table: SystoolTable
  handlers: Readonly<{ [tool: string]: SystoolHandler }>
  /** §10.8: the surface statements at composition time — a thunk,
   * because surfaces announce and vanish at runtime while the Step
   * stands. */
  surfaces?: () => readonly SurfaceStatement[]
  budget?: WindowBudget
  walls?: Walls
  /** §10.15: the continuation carry register — runtime memory keyed to
   * minted call IDs; absent, every continuation re-derives. */
  carries?: Carries
  /** §19.6: the Computer engine; absent, the computer route stays
   * ungranted at dispatch (§14.4). */
  manager?: ProcessManager
  /** §11.12: the composition wall a Computer-backed call detaches at;
   * absent, the wait lasts to the recorded terminal. */
  toolProcessBudgetMs?: number
  /** §17 Priors 5: the composition bound on one pass's calls — overflow
   * lands as one inert record naming what it dropped; absent means
   * unbounded. */
  passCallLimit?: number
  /** §10.5: the composition bound on one materialized media unit —
   * larger accepted bytes stay compact and the skip is stated as a
   * context notice; absent, the default holds. */
  mediaBudgetBytes?: number
  /** §18.3: the `machine.step` channel — what settled, each call's
   * dispatch and outcome; unwired says nothing. */
  log?: Log
  /** §11.16/§18.2: the composition redactor at the provider door — the
   * composed ModelContext never carries a secret value, so a block a
   * value once leaked into projects its evidence mark instead of
   * re-sending the bytes forever; unwired, the context leaves as
   * composed. */
  redact?: Redactor
  /** §7.5: an idle target of a settled delivery becomes runnable —
   * entered through a passed callback (§16.2); absent, the delivery
   * still commits and the target runs at its next ingress. */
  wake?: (head: HeadName) => void
  signal?: AbortSignal
}>

export type StepOutcome =
  | Readonly<{ kind: "settled"; tip: BlockId; calls: number; continuation: boolean }>
  | Readonly<{ kind: "empty"; fault: Fault }>
  | Readonly<{ kind: "fence-lost" }>
  /** §10.13: a failed pass carries its class — `compose` faults are
   * deterministic for the StepView (an unchanged rerun ends identically
   * by construction), `output` faults depend on the sampled pass. The
   * ladder picks the rung from the class, never from guesswork. */
  | Readonly<{ kind: "fault"; phase: "compose" | "output"; fault: Fault }>

/** What the composer tells a surface (§10.6): a part beside it, entered
 * through a passed callback (§16.2). */
export type StepObserver = (seen: Readonly<{ kind: "event"; event: ModelEvent }> | Readonly<{ kind: "phase"; phase: "tool" }>) => void

/** One barrier's dispatch inputs, bundled so a foreign fence loss can
 * re-derive the settlement from the same admitted facts. */
type DispatchContext = Readonly<{
  call: Block
  admitted: ReturnType<typeof admitSystoolCall>
  view: StepView
  headName: HeadName
  userTools: ReadonlyMap<string, Extract<ToolEntry, { kind: "user" }>>
  bindings: ReturnType<typeof foldBindingView>
  signal: AbortSignal
  observe?: StepObserver
}>

type DispatchedCall = SettledCall & Readonly<{ recompose: () => Promise<DispatchedCall> }>

const modelProvenance = { kind: "model", data: null }

const utf8Strict = new TextDecoder("utf-8", { fatal: true })

/** §10.5: the default bound on one materialized media unit — roughly a
 * provider request ceiling; composition overrides via StepParts. */
const DEFAULT_MEDIA_BUDGET_BYTES = 20 * 1024 * 1024

/** The trailing exchange (§10.3/§10.15): the contiguous calls and
 * results the window ends with — the pass the next generation is
 * continuing. Prepared landings ride behind it; anything older is
 * history. */
const trailingExchange = (blocks: readonly Block[]): Readonly<{ firstCall: BlockId | undefined; results: readonly Block[] }> => {
  let firstCall: BlockId | undefined
  const results: Block[] = []
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i]
    if (block === undefined || block.type !== MESSAGE_TYPE) break
    const role = decodeMessage(block.payload).role
    if (role === "user" && firstCall === undefined && results.length === 0) continue
    if (role === "tool_call") {
      firstCall = block.id
      continue
    }
    if (role === "tool_result") {
      results.push(block)
      continue
    }
    break
  }
  return { firstCall, results }
}

/**
 * The Step (§16): the settlement around exactly one Model pass over one
 * captured HeadState. The composer holds two laws — the fence (every
 * commit carries the captured tip and epoch, and a lost fence stops
 * silently) and the order (§14.8: systools are barriers settling in
 * emission order). Every other duty is a part beside it (§16.2).
 */
export class Step {
  private readonly parts: StepParts

  constructor(parts: StepParts) {
    // §17.3/§14.3: a granted contract without its handler would project
    // a tool that dispatches tool_ungranted — declaration and dispatch
    // may never observe different grants, so composition refuses here.
    for (const contract of parts.table.contracts()) {
      if (parts.handlers[contract.name as string] === undefined) {
        throw fault("systool_handler_missing", { tool: contract.name })
      }
    }
    this.parts = parts
  }

  async run(headName: HeadName, runSignal?: AbortSignal, observe?: StepObserver): Promise<StepOutcome> {
    const { records } = this.parts
    const snapshot = await records.snapshot()
    const state = await records.getHead(snapshot, headName)
    if (state === undefined) throw fault("head_unknown", { head: headName })
    if (state.status !== "open") throw fault("head_closed", { head: headName })

    // §10.13: a compose fault is deterministic for the StepView — it
    // returns as its class, never thrown into the wire rung where an
    // unchanged rerun would repeat identically and silently forever.
    let composed: Awaited<ReturnType<Step["compose"]>>
    try {
      composed = await this.compose(state, snapshot)
    } catch (error) {
      if (isFault(error)) return { kind: "fault", phase: "compose", fault: error.fault }
      throw error
    }
    const { view, landings, bindings, userTools, computerGranted, config, context } = composed
    const prefix = state.inputQueue
    let chainTip = composed.chainTip

    const signal = runSignal ?? this.parts.signal ?? new AbortController().signal
    const raw = this.parts.model.generate(config, context, signal)
    const walled = this.parts.walls === undefined ? raw : wallEvents(raw, this.parts.walls)
    const stream =
      observe === undefined
        ? walled
        : (async function* () {
            for await (const event of walled) {
              observe({ kind: "event", event })
              yield event
            }
          })()
    const pass = await foldPass(stream)

    // §10.12: a quiescent pass without an assistant block is a fault;
    // nothing empty reaches the record (§16.3).
    if (pass.text.length === 0 && pass.calls.length === 0 && pass.media.length === 0) {
      return { kind: "empty", fault: { code: "model_empty_pass", detail: { head: headName } } }
    }

    // §5.9: blob bytes become durable before the commit referencing them.
    // §10.13: a fault while turning the sampled pass into blocks — an
    // oversized text, an oversized call input — is the `output` class: a
    // rerun samples anew, so it earns the empty pass's rung, never the
    // wire's silent forever.
    const descriptors: Block[] = []
    let assistant: Block | undefined
    const calls: { block: Block; admitted: ReturnType<typeof admitSystoolCall> }[] = []
    try {
    for (const media of pass.media) {
      const blob = await this.parts.blobs.put(media.bytes)
      const descriptor = BlockClass.create({
        type: BLOB_TYPE,
        payload: { blob, mediaType: media.mediaType, size: media.bytes.byteLength },
        provenance: modelProvenance,
        parents: [],
      })
      view.addBlock(descriptor)
      descriptors.push(descriptor)
    }

    if (pass.text.length > 0 || descriptors.length > 0) {
      const parts = [
        ...(pass.text.length > 0 ? [{ kind: "text", text: pass.text }] : []),
        ...descriptors.map((d) => ({ kind: "block", block: d.id })),
      ]
      assistant = BlockClass.create({
        type: MESSAGE_TYPE,
        payload: { role: "assistant", parts },
        provenance: modelProvenance,
        parents: [chainTip, ...descriptors.map((d) => d.id)],
      })
      view.addBlock(assistant)
      chainTip = assistant.id
    }

    // §17 Priors 5: output is bounded by the composition limit; overflow
    // lands as one inert record naming what it dropped — an invisible
    // truncation is the same lie as a silent empty success.
    const limit = this.parts.passCallLimit
    const bounded = limit === undefined ? pass.calls : pass.calls.slice(0, limit)
    const droppedCalls = pass.calls.slice(bounded.length)

    // §16.1: resolve targets in emission order; §14.6: an inadmissible
    // call commits with targets: null and its exact fault.
    for (const decoded of bounded) {
      let admitted: ReturnType<typeof admitSystoolCall>
      let toolText: string
      try {
        const tool = toolNameFrom(decoded.tool)
        toolText = tool
        if (this.parts.table.contract(tool) !== undefined) {
          admitted = admitSystoolCall(view, tool, decoded.input, assistant?.id)
        } else {
          const declared = userTools.get(tool)
          if (declared === undefined) {
            admitted = { targets: null, fault: { code: "tool_ungranted", detail: { tool } } }
          } else {
            // §14.4: the declared schema answers a defective input
            // pointedly before any engine runs — the machine already
            // holds the descriptor.
            const schema = isJsonObject(declared.descriptor) ? (declared.descriptor["input"] as JsonValue) ?? null : null
            const hint = pointedInputFault(tool, decoded.input, schema)
            admitted =
              hint !== undefined
                ? { targets: null, fault: hint }
                : admitUserCall(view, declared.address, computerGranted, (impl) => routeOf((id) => view.block(id), impl))
          }
        }
      } catch {
        // §14.6: the inert variant keeps the observed name — scrubbed and
        // capped, never interpreted; the fault teaches the mend.
        toolText = scrubObservedToolText(decoded.tool)
        admitted = {
          targets: null,
          fault: {
            code: "tool_name_invalid",
            detail: {
              expected: "lowercase [a-z0-9_-], starting with a letter",
              mend: "call a declared tool by its exact name",
            },
          },
        }
      }
      // §17 Priors 5: the first call carries the collapse count.
      const counted = decoded.repeated > 1 ? { repeated: decoded.repeated } : {}
      const payload: JsonValue =
        admitted.targets === null
          ? { role: "tool_call", tool: toolText, input: decoded.input, targets: null, fault: admitted.fault as unknown as JsonValue, ...counted }
          : { role: "tool_call", tool: toolText, input: decoded.input, targets: admitted.targets, ...counted }
      const block = BlockClass.create({
        type: MESSAGE_TYPE,
        payload,
        provenance: modelProvenance,
        parents: [chainTip, ...exposedBlockIds(MESSAGE_TYPE, payload)],
      })
      view.addBlock(block)
      calls.push({ block, admitted })
      chainTip = block.id
    }

    const firstDropped = droppedCalls[0]
    if (firstDropped !== undefined) {
      const overflowFault: JsonValue = {
        code: "pass_output_overflow",
        detail: {
          limit: limit ?? 0,
          dropped: droppedCalls.length,
          mend: "the pass emitted more calls than the composition limit; repeat the essential calls next pass",
        },
      }
      const payload: JsonValue = {
        role: "tool_call",
        tool: scrubObservedToolText(firstDropped.tool),
        input: firstDropped.input,
        targets: null,
        fault: overflowFault,
      }
      const block = BlockClass.create({ type: MESSAGE_TYPE, payload, provenance: machineProvenance("overflow"), parents: [chainTip] })
      view.addBlock(block)
      calls.push({ block, admitted: { targets: null, fault: overflowFault as unknown as Fault } })
      chainTip = block.id
    }
    } catch (error) {
      if (isFault(error)) return { kind: "fault", phase: "output", fault: error.fault }
      throw error
    }

    // The settlement commit: one atomic act appends the prepared blocks,
    // dequeues the captured prefix and advances the Head (§16.1, §16.6).
    const log = this.parts.log ?? SILENT
    try {
      await records.commit({
        blocks: [...descriptors, ...landings, ...(assistant === undefined ? [] : [assistant]), ...calls.map((c) => c.block)],
        applyRefs: [],
        headChanges: [new Head(state).advance(chainTip, prefix.length)],
      })
    } catch (error) {
      if (isFault(error) && error.fault.code === "head_fence_lost") return { kind: "fence-lost" } // §16.2: a lost fence stops silently
      throw error
    }
    // §18.5: the record speaks here and nothing between re-derives it.
    log.info("settled", () => ({ head: headName, tip: chainTip, landed: prefix.length, calls: calls.length }))
    // §10.15: the pass's carry keys to its first minted call — returned
    // while the window still ends with this exchange; restart forgets.
    this.parts.carries?.keep(calls[0]?.block.id, pass.carry)

    // §14.8: every systool is an ordering barrier — results settle in
    // emission order, each committed under the locally tracked fence
    // (§16.2): the settlement put the Head at (chainTip, epoch+1) and
    // each barrier advances once from there, so an interrupt's epoch
    // bump (§7.7) fails the next commit instead of being absorbed by a
    // fresh read.
    if (calls.length > 0) observe?.({ kind: "phase", phase: "tool" })
    let execTip = chainTip
    let expected: HeadState = { name: headName, tip: chainTip, epoch: state.epoch + 1, status: "open", inputQueue: [] }
    const isUserToolCall = (entry: { admitted: ReturnType<typeof admitSystoolCall> }): boolean =>
      entry.admitted.targets !== null && entry.admitted.targets["implementation"] !== undefined
    let index = 0
    while (index < calls.length) {
      // §7.10: past an abort nothing new dispatches — the scheduler's
      // next look re-reads the truth and settles the batch by the §7.9
      // table.
      if (signal.aborted) return { kind: "fence-lost" }
      // §14.8: a systool is a barrier of one; consecutive user tools fan
      // out — dispatched concurrently, settled in emission order, so
      // order never depends on completion speed.
      let width = 1
      const leading = calls[index]
      if (leading !== undefined && isUserToolCall(leading)) {
        for (let next = calls[index + width]; next !== undefined && isUserToolCall(next); next = calls[index + width]) width += 1
      }
      const batch = calls.slice(index, index + width)
      const dispatchedBatch = await Promise.all(
        batch.map(({ block: call, admitted }) =>
          this.dispatchCall({ call, admitted, view, headName, userTools, bindings, signal, ...(observe === undefined ? {} : { observe }) }),
        ),
      )
      for (const [offset, first] of dispatchedBatch.entries()) {
        const entry = batch[offset]
        if (entry === undefined) break
        const call = entry.block
        let dispatched = first
        for (let attempt = 0; ; attempt++) {
          const heads = dispatched.closeSelf ? await this.headsNow() : () => undefined
          const settlement = composeCallSettlement({
            read: (id) => view.block(id),
            heads,
            state: expected,
            fromTip: execTip,
            provenance: machineProvenance("result"),
            settled: dispatched,
            remaining: calls.slice(index + offset + 1).map((c) => c.block),
            closeCause: { code: "head_closed", detail: { head: headName } },
          })
          try {
            await records.commit(settlement.commit)
          } catch (error) {
            if (!isFault(error) || error.fault.code !== "head_fence_lost") throw error
            const detail = error.fault.detail
            const lost = isJsonObject(detail) ? detail["head"] : undefined
            if (lost === undefined || lost === (headName as string) || attempt >= 6) {
              return { kind: "fence-lost" } // §16.2: our lost fence stops silently
            }
            // §7.5: a foreign fence is not ours — the target moved between
            // the handler's read and this commit. Only the foreign truth
            // recomposes; the own advance stands, so the message is never
            // lost and the call never strands.
            dispatched = await dispatched.recompose()
            continue
          }
          for (const block of settlement.commit.blocks) view.addBlock(block)
          for (const changed of settlement.commit.headChanges) {
            if (changed.name !== headName) this.parts.wake?.(changed.name) // §7.5: an idle target becomes runnable
          }
          execTip = settlement.tip
          expected = { name: headName, tip: settlement.tip, epoch: expected.epoch + 1, status: "open", inputQueue: [] }
          log.debug("call settled", () => {
            const decoded = decodeMessage(call.payload)
            const settled = decodeMessage(settlement.result.payload)
            return {
              head: headName,
              tool: decoded.role === "tool_call" ? decoded.tool : "",
              status: settled.role === "tool_result" ? settled.status : "",
            }
          })
          break
        }
        if (dispatched.closeSelf) return { kind: "settled", tip: execTip, calls: calls.length, continuation: false }
      }
      index += width
    }

    return { kind: "settled", tip: execTip, calls: calls.length, continuation: calls.length > 0 }
  }

  /** A fresh head reader for terminal chains — taken only when a
   * self-close must terminalize the batch's remaining calls (§6.7). */
  private async headsNow(): Promise<(name: HeadName) => HeadState | undefined> {
    const at = await this.parts.records.snapshot()
    return (name) => at.head(name)
  }

  /**
   * One dispatched call reduced to its settlement shape (§14.9). The
   * returned `recompose` re-derives the foreign truth after a foreign
   * fence loss: an internal handler re-runs — its store changes commit
   * only with its result (§14.15c), so a re-run re-reads the moved
   * target and repeats nothing — while engines with external effects
   * never re-run: their only foreign change is the callee close, which
   * recomposes from the callee's fresh state.
   */
  private async dispatchCall(ctx: DispatchContext): Promise<DispatchedCall> {
    const { call, admitted, view, headName } = ctx
    const records = this.parts.records
    const still = (settled: SettledCall): DispatchedCall => {
      const fixed: DispatchedCall = { ...settled, recompose: async () => fixed }
      return fixed
    }
    if (admitted.targets === null) {
      return still({
        payload: { role: "tool_result", call: call.id, status: "fault", fault: admitted.fault as unknown as JsonValue },
        extraBlocks: [],
        otherHeads: [],
        closeSelf: false,
      })
    }
    const message = decodeMessage(call.payload) as ToolCall & { targets: ToolTargets }
    const userImplementation = message.targets["implementation"]
    if (userImplementation !== undefined && this.parts.table.contract(message.tool) === undefined) {
      if (routeOf((id) => view.block(id), userImplementation) === "computer") {
        // §14.4: dispatch consumes the pin and rechecks authority.
        const manager = this.parts.manager
        if (manager === undefined) {
          return still({
            payload: { role: "tool_result", call: call.id, status: "fault", fault: { code: "tool_route_ungranted", detail: { route: "computer" } } },
            extraBlocks: [],
            otherHeads: [],
            closeSelf: false,
          })
        }
        const outcome = await runComputerTool({
          manager,
          records,
          blobs: this.parts.blobs,
          ownHead: headName,
          call,
          implementation: userImplementation,
          input: message.input,
          descriptor: ctx.userTools.get(message.tool as string)?.descriptor ?? {},
          ...(this.parts.toolProcessBudgetMs === undefined ? {} : { budgetMs: this.parts.toolProcessBudgetMs }),
          signal: ctx.signal,
        })
        const payload: JsonValue =
          outcome.status === "ok"
            ? {
                role: "tool_result",
                call: call.id,
                status: "ok",
                parts: outcome.parts,
                ...(outcome.detached === undefined ? {} : { process: outcome.detached.process, detached: true }),
                ...(outcome.framed?.kind === "files" ? { files: outcome.framed.files } : {}),
                ...(outcome.framed?.kind === "tree" ? { tree: outcome.framed.manifest.id } : {}),
              }
            : {
                role: "tool_result",
                call: call.id,
                status: outcome.status,
                fault: outcome.fault as unknown as JsonValue,
                ...(outcome.parts.length === 0 ? {} : { parts: outcome.parts }),
              }
        return still({
          payload,
          // §11.10: the manifest commits atomically with its result.
          extraBlocks: outcome.status === "ok" && outcome.framed?.kind === "tree" ? [outcome.framed.manifest] : [],
          otherHeads: [],
          closeSelf: false,
          // §14.13: referenced output attaches as ordered parents — no
          // merge; the terminal process block comes last (§11.11), and
          // the invoking call stays exposed (§4.7) beyond the fan-out.
          resultParents: [call.id, ...outcome.parents],
        })
      }
      // §14.12: whatever ends this call, the callee's closure recomposes
      // from its fresh state — never by re-running the tool.
      const closeCause: Fault = { code: "head_closed", detail: { head: headName } }
      const recomposeClose = (payload: JsonValue): (() => Promise<DispatchedCall>) => {
        const again = async (): Promise<DispatchedCall> => {
          const closure = await closeStrandedCallee(records, call.id, closeCause)
          return { payload, extraBlocks: closure.blocks, otherHeads: closure.changes, closeSelf: false, recompose: again }
        }
        return again
      }
      let outcome: UserToolOutcome
      try {
        outcome = await runUserTool({
          records,
          runStep: (calleeHead) => this.run(calleeHead, ctx.signal, ctx.observe), // §16.2: parts re-enter through a passed callback
          ownHead: headName,
          call,
          tool: message.tool,
          implementation: userImplementation,
          input: message.input,
          callerBindings: ctx.bindings,
          signal: ctx.signal, // §7.10
        })
      } catch (error) {
        // §14.12: a throw out of the callee driver settles the call as
        // its fault and closes the stranded callee in the same commit.
        const payload: JsonValue = { role: "tool_result", call: call.id, status: "fault", fault: asFault(error, "tool_failed") as unknown as JsonValue }
        const closure = await closeStrandedCallee(records, call.id, closeCause)
        return { payload, extraBlocks: closure.blocks, otherHeads: closure.changes, closeSelf: false, recompose: recomposeClose(payload) }
      }
      const payload: JsonValue = outcome.ok
        ? // §14.11: the pinned part exposes the callee tip, and the graph
          // law (§4.7) makes it the second parent — the only merge in the
          // machine needs no second mechanism.
          { role: "tool_result", call: call.id, status: "ok", parts: outcome.parts }
        : { role: "tool_result", call: call.id, status: "fault", fault: outcome.fault as unknown as JsonValue }
      return {
        payload,
        extraBlocks: [],
        // §14.12: the callee closes atomically with the caller's terminal result.
        otherHeads: outcome.ok ? [outcome.close] : outcome.close === undefined ? [] : [outcome.close],
        closeSelf: false,
        recompose: recomposeClose(payload),
      }
    }
    const handler = this.parts.handlers[message.tool as string]
    if (handler === undefined) {
      // §14.4: dispatch rechecks authority.
      return still({
        payload: { role: "tool_result", call: call.id, status: "fault", fault: { code: "tool_ungranted", detail: { tool: message.tool } } },
        extraBlocks: [],
        otherHeads: [],
        closeSelf: false,
      })
    }
    try {
      const outcome = await handler({
        call,
        message,
        ownHead: headName,
        records,
        signal: ctx.signal,
        hasActiveProcess: (h) => this.parts.manager?.hasActiveFor(h) ?? false,
      })
      // §14.9/§15.1: the exact success field is the contract's — a
      // handler answering another field is a machine defect, settled as
      // its fault with none of its state changes riding along.
      const contract = this.parts.table.contract(message.tool)
      if (!("indeterminate" in outcome) && contract !== undefined && outcome.field !== contract.success) {
        return still({
          payload: {
            role: "tool_result",
            call: call.id,
            status: "fault",
            fault: { code: "systool_contract_violated", detail: { tool: message.tool, expected: contract.success, observed: outcome.field } },
          },
          extraBlocks: [],
          otherHeads: [],
          closeSelf: false,
        })
      }
      // §15.6/§15.8: an uncertain effect settles indeterminate.
      const payload = settledPayload(call.id, outcome)
      if ("indeterminate" in outcome) {
        return still({ payload, extraBlocks: [], otherHeads: [], closeSelf: false })
      }
      const settled: SettledCall = {
        payload,
        extraBlocks: outcome.extraBlocks ?? [],
        otherHeads: outcome.headChanges ?? [],
        closeSelf: outcome.closeSelf === true,
      }
      return { ...settled, recompose: () => this.dispatchCall(ctx) }
    } catch (error) {
      return still({
        payload: { role: "tool_result", call: call.id, status: "fault", fault: asFault(error, "tool_failed") as unknown as JsonValue },
        extraBlocks: [],
        otherHeads: [],
        closeSelf: false,
      })
    }
  }

  /** §16.1 compose: the captured snapshot through the neutral
   * ModelContext — landings prepared uncommitted, BindingView folded
   * from the captured tip, prefix, tools, config and Window projected.
   * Deterministic for the StepView (§16.7); every fault it throws is
   * the `compose` class of §10.13. */
  private async compose(state: HeadState, snapshot: RecordSnapshot) {
    const view = new StepView(snapshot)

    // §7.3: the captured queue prefix becomes chained first-parent user
    // blocks, prepared before the provider call and committed only with
    // the settlement (§7.4).
    const landings: Block[] = []
    let chainTip: BlockId = state.tip
    for (const queued of state.inputQueue) {
      const landing = BlockClass.create({
        type: MESSAGE_TYPE,
        payload: { role: "user", parts: [{ kind: "block", block: queued }] },
        provenance: machineProvenance("landing"),
        parents: [chainTip, queued],
      })
      view.addBlock(landing)
      landings.push(landing)
      chainTip = landing.id
    }

    // §16.1: fold BindingView from the captured tip.
    const reader = (id: BlockId) => view.block(id)
    const bindings = foldBindingView(reader, state.tip)
    // §9.5/§10.5: the config resolves before projection, and the
    // adapter states the selected model's input modalities — its own
    // zoo knowledge; the §10.3 materialization consults that answer.
    const config = this.resolveConfig(bindings)
    const modalities = this.parts.model.modalities === undefined ? undefined : await this.parts.model.modalities(config.model)
    const mediaBudget = this.parts.mediaBudgetBytes ?? DEFAULT_MEDIA_BUDGET_BYTES
    const mediaNotices: Fault[] = []
    /** §10.3/§10.5: one materialization of accepted bytes — base64
     * beside the compact reference; an over-budget skip states itself
     * as a context notice instead of degrading silently. */
    const materializeMedia = async (descriptor: Block, loaded?: Bytes): Promise<MediaPart | undefined> => {
      const record = decodeBlobRecord(descriptor.payload)
      if (!mediaAccepted(modalities, record.mediaType)) return undefined
      if (record.size > mediaBudget) {
        mediaNotices.push({
          code: "media_over_budget",
          detail: {
            block: descriptor.id,
            mediaType: record.mediaType,
            size: record.size,
            budget: mediaBudget,
            mend: "the descriptor stays compact; a program can split or transform the bytes",
          },
        })
        return undefined
      }
      const bytes = loaded ?? (await this.parts.blobs.get(record.blob))
      if (bytes === undefined) throw fault("blob_bytes_missing", { blob: record.blob })
      const data = descriptor.provenance.data
      const name = isJsonObject(data) && typeof data["name"] === "string" ? data["name"] : undefined
      return { kind: "media", mediaType: record.mediaType, data: bytesToBase64(bytes), ...(name === undefined ? {} : { name }) }
    }

    // §9.8: the window/after boundary with its establishing pair.
    const windowAfter = bindings.get(WINDOW_AFTER_KEY)
    let boundary
    if (windowAfter !== undefined) {
      if (windowAfter.address === undefined) throw fault("window_after_invalid", { expected: "an address, no content" })
      boundary = { block: view.resolveAddress(windowAfter.address), establishedBy: windowAfter.result }
    }

    const windowBlocks = [...foldWindow(reader, state.tip, boundary, this.parts.budget), ...landings]

    // §10.3/§10.15: the trailing exchange — the pass the next generation
    // is continuing. Its sys_read blob targets materialize — UTF-8 text
    // as text, other accepted bytes as media riding beside the rendered
    // result; its carry returns. Everything older stays compact and
    // carries nothing.
    const trailing = trailingExchange(windowBlocks)
    const materialized = new Map<BlobId, string>()
    const trailingMedia = new Map<string, MediaPart[]>()
    for (const result of trailing.results) {
      const message = decodeMessage(result.payload)
      if (message.role !== "tool_result" || message.status !== "ok") continue
      const invoking = view.block(message.call)
      if (invoking === undefined || invoking.type !== MESSAGE_TYPE) continue
      const call = decodeMessage(invoking.payload)
      if (call.role !== "tool_call" || (call.tool as string) !== "sys_read" || call.targets === null) continue
      const pin = call.targets["address"]
      if (pin === undefined) continue
      const target = view.block(pin)
      if (target === undefined || target.type !== BLOB_TYPE) continue
      const record = decodeBlobRecord(target.payload)
      const bytes = await this.parts.blobs.get(record.blob)
      if (bytes === undefined) throw fault("blob_bytes_missing", { blob: record.blob })
      try {
        materialized.set(record.blob, utf8Strict.decode(bytes))
      } catch {
        // §10.3/§10.5: not text — accepted media materializes beside the
        // rendered result; anything else stays the compact descriptor,
        // never a guess.
        const media = await materializeMedia(target, bytes)
        if (media !== undefined) trailingMedia.set(result.id, [...(trailingMedia.get(result.id) ?? []), media])
      }
    }
    const trailingResultIds = new Set(trailing.results.map((b) => b.id))

    // §10.3/§10.5: the prepared input materializes its accepted media —
    // one message level deep, the attachment shape (§3.6): the pass
    // answers these bytes, so these bytes are what it sees.
    const landingMedia = new Map<string, readonly MediaPart[]>()
    for (const landing of landings) {
      const message = decodeMessage(landing.payload)
      if (message.role === "tool_call" || message.role === "tool_result") continue
      const parts: MediaPart[] = []
      for (const descriptor of exposedMediaDescriptors(reader, message.parts)) {
        const media = await materializeMedia(descriptor)
        if (media !== undefined) parts.push(media)
      }
      if (parts.length > 0) landingMedia.set(landing.id, parts)
    }

    const window: WindowMessage[] = windowBlocks.map((block) => {
      if (block.type !== MESSAGE_TYPE) throw fault("trajectory_invalid", { block: block.id, type: block.type })
      const message = decodeMessage(block.payload)
      // §10.2/§15.9: projection derives here, once, against the StepView —
      // the adapter renders it and never reads a store.
      if (message.role === "tool_call") return { id: block.id, message }
      if (message.role === "tool_result") {
        const rendered = trailingResultIds.has(block.id)
          ? renderResult(reader, message, (blob) => materialized.get(blob))
          : renderResult(reader, message)
        const media = trailingMedia.get(block.id)
        return { id: block.id, message, rendered, ...(media === undefined ? {} : { media }) }
      }
      const projected = projectParts(reader, message.parts)
      const media = landingMedia.get(block.id)
      return { id: block.id, message, projected: media === undefined ? projected : [...projected, ...media] }
    })

    // §10.4: Machine loads selected bytes before composition.
    const blobText = new Map<BlobId, string>()
    for (const binding of inCanonicalKeyOrder(bindings)) {
      if (classifyKey(binding.key).kind !== "prefix" || binding.address === undefined) continue
      const block = view.block(view.resolveAddress(binding.address))
      if (block === undefined || block.type !== BLOB_TYPE) continue
      const record = decodeBlobRecord(block.payload)
      const bytes = await this.parts.blobs.get(record.blob)
      if (bytes === undefined) throw fault("blob_bytes_missing", { blob: record.blob })
      try {
        blobText.set(record.blob, utf8Strict.decode(bytes))
      } catch {
        // stays unset: projectPrefix faults it as prefix_blob_not_text (§9.6)
      }
    }

    const prefixEntries = projectPrefix(bindings, {
      resolve: (address) => view.resolveAddress(address),
      block: reader,
      blobText: (id) => blobText.get(id),
    })
    const projection = this.parts.table.project(bindings)
    // Dispatch keeps the whole declared map, so a call against an
    // omitted route still answers with its precise fault (§14.4).
    const userTools = new Map<string, Extract<ToolEntry, { kind: "user" }>>(
      projection.tools.flatMap((t) => (t.entry.kind === "user" ? [[t.tool as string, t.entry]] : [])),
    )
    const computerGranted = this.parts.table.contract(toolNameFrom("sys_spawn")) !== undefined
    // §14.4: projection omits an ungranted route — a computer-routed
    // declaration never projects on a machine without the capability;
    // the notice teaches instead of a dead tool.
    const notices: Fault[] = [...projection.notices, ...mediaNotices]
    const projectedTools = projection.tools.filter((t) => {
      if (t.entry.kind !== "user" || computerGranted) return true
      try {
        if (routeOf(reader, view.resolveAddress(t.entry.address)) !== "computer") return true
      } catch {
        return true // an unresolvable pin projects; its call answers precisely
      }
      notices.push({
        code: "tool_route_ungranted",
        detail: { tool: t.tool, route: "computer", mend: "this machine grants no Computer; the declaration stands but cannot run here" },
      })
      return false
    })

    // §11.16 at the provider door: the whole composed context — pure
    // JSON by its types — passes the composition redactor through one
    // canonical text form, so a historic block a value leaked into
    // reads as its evidence mark with zero migration.
    const context = this.redactContext(
      composeContext({
        prefix: prefixEntries,
        surfaces: this.parts.surfaces?.() ?? [],
        window,
        brief: composeBrief(state.inputQueue.length > 0 ? "input" : "results"),
        tools: projectedTools,
        carry: this.parts.carries?.take(trailing.firstCall) ?? null, // §10.15
        notices,
      }),
    )

    return { view, landings, chainTip, bindings, userTools, computerGranted, config, context }
  }

  /** §9.5/§10.18: `model/config` is one inline ModelConfig read by the
   * same reader the write door refused with; it selects only a
   * composition-admitted model and can mint nothing. */
  private resolveConfig(bindings: ReturnType<typeof foldBindingView>): ModelConfig {
    for (const binding of bindings.values()) {
      if (classifyKey(binding.key).kind !== "model-config") continue
      const read = readModelConfigValue(binding.value)
      if (read !== undefined) return read
    }
    return this.parts.config
  }

  /** §11.16/§18.2: ModelContext is pure JSON by its types, so the one
   * canonical text round-trip scrubs every string in it. */
  private redactContext(context: ModelContext): ModelContext {
    return redactJson(this.parts.redact, context)
  }
}
