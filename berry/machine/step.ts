import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { asFault, isFault } from "../core/fault.ts"
import { fault } from "../core/fault.ts"
import type { BlobId, BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { BLOB_TYPE, Block as BlockClass, MESSAGE_TYPE } from "../core/block.ts"
import { decodeBlobRecord } from "../core/blob.ts"
import type { HeadName } from "../core/names.ts"
import { toolNameFrom } from "../core/names.ts"
import type { HeadChange } from "../core/store-model.ts"
import { decodeMessage, scrubObservedToolText } from "../core/message.ts"
import type { ToolCall, ToolTargets } from "../core/message.ts"
import { exposedBlockIds } from "../core/graph.ts"
import { foldBindingView, WINDOW_AFTER_KEY, classifyKey, inCanonicalKeyOrder } from "../core/binding-view.ts"
import { foldWindow } from "../core/window.ts"
import type { WindowBudget } from "../core/window.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import type { Model, ModelConfig, ModelContext, ModelEvent, WindowMessage } from "../ports/model.ts"
import type { Log, Redactor } from "../ports/log.ts"
import { SILENT } from "../ports/log.ts"
import { composeBrief, composeContext, projectPrefix } from "../mmi/context.ts"
import type { SurfaceStatement } from "../mmi/context.ts"
import { projectParts, renderResult } from "../mmi/result-render.ts"
import { foldPass } from "../mmi/decode.ts"
import { StepView } from "./step-view.ts"
import { Head } from "./head.ts"
import { admitSystoolCall, admitUserCall } from "./admission.ts"
import { pointedInputFault } from "./input-hints.ts"
import type { SystoolTable, ToolEntry } from "./systool-table.ts"
import type { SystoolHandler } from "./systools.ts"
import { settledPayload } from "./systools.ts"
import { runUserTool } from "./user-tools.ts"
import { runComputerTool } from "./computer-tool.ts"
import type { ProcessManager } from "./process-manager.ts"
import { routeOf } from "./materialize.ts"
import { terminalChain } from "./unfinished.ts"
import type { Walls } from "./walls.ts"
import { wallEvents } from "./walls.ts"

export type StepParts = Readonly<{
  records: RecordStore
  blobs: BlobStore
  model: Model
  config: ModelConfig
  table: SystoolTable
  handlers: Readonly<{ [tool: string]: SystoolHandler }>
  surfaces?: readonly SurfaceStatement[]
  budget?: WindowBudget
  walls?: Walls
  carry?: JsonValue | null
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
  /** §18.3: the `machine.step` channel — what settled, each call's
   * dispatch and outcome; unwired says nothing. */
  log?: Log
  /** §11.16/§18.2: the composition redactor at the provider door — the
   * composed ModelContext never carries a secret value, so a block a
   * value once leaked into projects its evidence mark instead of
   * re-sending the bytes forever; unwired, the context leaves as
   * composed. */
  redact?: Redactor
  signal?: AbortSignal
}>

export type StepOutcome =
  | Readonly<{ kind: "settled"; tip: BlockId; calls: number; continuation: boolean }>
  | Readonly<{ kind: "empty"; fault: Fault }>
  | Readonly<{ kind: "fence-lost" }>

/** What the composer tells a surface (§10.6): a part beside it, entered
 * through a passed callback (§16.2). */
export type StepObserver = (seen: Readonly<{ kind: "event"; event: ModelEvent }> | Readonly<{ kind: "phase"; phase: "tool" }>) => void

const modelProvenance = { kind: "model", data: null }
const machineProvenance = (op: string) => ({ kind: "machine", data: { op } })

const utf8Strict = new TextDecoder("utf-8", { fatal: true })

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
    this.parts = parts
  }

  async run(headName: HeadName, runSignal?: AbortSignal, observe?: StepObserver): Promise<StepOutcome> {
    const { records } = this.parts
    const snapshot = await records.snapshot()
    const state = await records.getHead(snapshot, headName)
    if (state === undefined) throw fault("head_unknown", { head: headName })
    if (state.status !== "open") throw fault("head_closed", { head: headName })

    const view = new StepView(snapshot)
    const prefix = state.inputQueue

    // §7.3: the captured queue prefix becomes chained first-parent user
    // blocks, prepared before the provider call and committed only with
    // the settlement (§7.4).
    const landings: Block[] = []
    let chainTip: BlockId = state.tip
    for (const queued of prefix) {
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

    // §9.8: the window/after boundary with its establishing pair.
    const windowAfter = bindings.get(WINDOW_AFTER_KEY)
    let boundary
    if (windowAfter !== undefined) {
      if (windowAfter.at === undefined) throw fault("window_after_invalid", { expected: "an address, no content" })
      boundary = { block: view.resolveAddress(windowAfter.at), establishedBy: windowAfter.result }
    }

    const windowBlocks = [...foldWindow(reader, state.tip, boundary, this.parts.budget), ...landings]
    const window: WindowMessage[] = windowBlocks.map((block) => {
      if (block.type !== MESSAGE_TYPE) throw fault("trajectory_invalid", { block: block.id, type: block.type })
      const message = decodeMessage(block.payload)
      // §10.2/§15.9: projection derives here, once, against the StepView —
      // the adapter renders it and never reads a store.
      if (message.role === "tool_call") return { id: block.id, message }
      if (message.role === "tool_result") return { id: block.id, message, rendered: renderResult(reader, message) }
      return { id: block.id, message, projected: projectParts(reader, message.parts) }
    })

    // §10.4: Machine loads selected bytes before composition.
    const blobText = new Map<BlobId, string>()
    for (const binding of inCanonicalKeyOrder(bindings)) {
      if (classifyKey(binding.key).kind !== "prefix" || binding.at === undefined) continue
      const block = view.block(view.resolveAddress(binding.at))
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
    const userTools = new Map<string, Extract<ToolEntry, { kind: "user" }>>(
      projection.tools.flatMap((t) => (t.entry.kind === "user" ? [[t.tool as string, t.entry]] : [])),
    )
    const computerGranted = this.parts.table.contract(toolNameFrom("sys_spawn")) !== undefined
    const config = this.resolveConfig(bindings)

    // §11.16 at the provider door: the whole composed context — pure
    // JSON by its types — passes the composition redactor through one
    // canonical text form, so a historic block a value leaked into
    // reads as its evidence mark with zero migration.
    const context = this.redactContext(
      composeContext({
        prefix: prefixEntries,
        surfaces: this.parts.surfaces ?? [],
        window,
        brief: composeBrief(prefix.length > 0 ? "input" : "results"),
        tools: projection.tools,
        carry: this.parts.carry ?? null,
        notices: projection.notices,
      }),
    )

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
    const descriptors: Block[] = []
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

    let assistant: Block | undefined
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
    const calls: { block: Block; admitted: ReturnType<typeof admitSystoolCall> }[] = []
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
                : admitUserCall(view, declared.at, computerGranted, (impl) => routeOf((id) => view.block(id), impl))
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

    // §14.8: every systool is an ordering barrier — results settle in
    // emission order, each committed with its own advance.
    if (calls.length > 0) observe?.({ kind: "phase", phase: "tool" })
    let execTip = chainTip
    for (const [index, { block: call, admitted }] of calls.entries()) {
      const latest = await records.snapshot()
      const current = await records.getHead(latest, headName)
      if (current === undefined || current.status !== "open") {
        return { kind: "settled", tip: execTip, calls: calls.length, continuation: false }
      }

      let payload: JsonValue
      let extraBlocks: readonly Block[] = []
      let otherHeads: readonly HeadChange[] = []
      let resultParents: readonly BlockId[] | undefined
      let closeSelf = false
      if (admitted.targets === null) {
        payload = { role: "tool_result", call: call.id, status: "fault", fault: admitted.fault as unknown as JsonValue }
      } else {
        const message = decodeMessage(call.payload) as ToolCall & { targets: ToolTargets }
        const userImplementation = message.targets["implementation"]
        if (userImplementation !== undefined && this.parts.table.contract(message.tool) === undefined) {
          if (routeOf((id) => view.block(id), userImplementation) === "computer") {
            // §14.4: dispatch consumes the pin and rechecks authority.
            const manager = this.parts.manager
            if (manager === undefined) {
              payload = { role: "tool_result", call: call.id, status: "fault", fault: { code: "tool_route_ungranted", detail: { route: "computer" } } }
            } else {
              const outcome = await runComputerTool({
                manager,
                records,
                blobs: this.parts.blobs,
                ownHead: headName,
                call,
                implementation: userImplementation,
                input: message.input,
                descriptor: userTools.get(message.tool as string)?.descriptor ?? {},
                ...(this.parts.toolProcessBudgetMs === undefined ? {} : { budgetMs: this.parts.toolProcessBudgetMs }),
                signal,
              })
              // §14.13: referenced output attaches as ordered parents — no
              // merge; the terminal process block comes last (§11.11), and
              // the invoking call stays exposed (§4.7) beyond the fan-out.
              resultParents = [call.id, ...outcome.parents]
              if (outcome.status === "ok" && outcome.framed?.kind === "tree") {
                extraBlocks = [outcome.framed.manifest] // §11.10: the manifest commits atomically with its result
              }
              payload =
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
            }
          } else {
            const outcome = await runUserTool({
              records,
              runStep: (calleeHead) => this.run(calleeHead), // §16.2: parts re-enter through a passed callback
              ownHead: headName,
              call,
              tool: message.tool,
              implementation: userImplementation,
              input: message.input,
              callerBindings: bindings,
            })
            if (outcome.ok) {
              // §14.11: the pinned part exposes the callee tip, and the graph
              // law (§4.7) makes it the second parent — the only merge in the
              // machine needs no second mechanism.
              payload = { role: "tool_result", call: call.id, status: "ok", parts: outcome.parts }
              otherHeads = [outcome.close] // §14.12: the callee closes atomically with the caller's terminal result
            } else {
              payload = { role: "tool_result", call: call.id, status: "fault", fault: outcome.fault as unknown as JsonValue }
              otherHeads = outcome.close === undefined ? [] : [outcome.close]
            }
          }
        } else {
          const handler = this.parts.handlers[message.tool as string]
          if (handler === undefined) {
            // §14.4: dispatch rechecks authority.
            payload = { role: "tool_result", call: call.id, status: "fault", fault: { code: "tool_ungranted", detail: { tool: message.tool } } }
          } else {
            try {
              const outcome = await handler({
                call,
                message,
                ownHead: headName,
                records,
                signal,
                hasActiveProcess: (h) => this.parts.manager?.hasActiveFor(h) ?? false,
              })
              // §15.6/§15.8: an uncertain effect settles indeterminate.
              payload = settledPayload(call.id, outcome)
              if (!("indeterminate" in outcome)) {
                extraBlocks = outcome.extraBlocks ?? []
                otherHeads = outcome.headChanges ?? []
                closeSelf = outcome.closeSelf === true
                for (const extra of extraBlocks) view.addBlock(extra)
              }
            } catch (error) {
              payload = { role: "tool_result", call: call.id, status: "fault", fault: asFault(error, "tool_failed") as unknown as JsonValue }
            }
          }
        }
      }

      const result = BlockClass.create({
        type: MESSAGE_TYPE,
        payload,
        provenance: machineProvenance("result"),
        parents: [execTip, ...(resultParents ?? exposedBlockIds(MESSAGE_TYPE, payload))],
      })
      view.addBlock(result)
      const settled = decodeMessage(result.payload)
      const applyRefs =
        settled.role === "tool_result" && settled.status === "ok" && settled.extension["ref"] !== undefined
          ? [result.id] // §8.4: applied through applyRefs in the same commit
          : []

      // §6.7: a self-close commits its own success there and terminalizes
      // only the others — the batch's later calls end in the same commit.
      let advanceTip = result.id
      let terminalBlocks: readonly Block[] = []
      if (closeSelf) {
        const chain = terminalChain(
          (id) => view.block(id),
          (name) => latest.head(name),
          calls.slice(index + 1).map((c) => c.block),
          result.id,
          { code: "head_closed", detail: { head: headName } },
        )
        terminalBlocks = chain.blocks
        otherHeads = [...otherHeads, ...chain.changes]
        advanceTip = chain.tip
      }

      try {
        await records.commit({
          blocks: [...extraBlocks, result, ...terminalBlocks],
          applyRefs,
          headChanges: [new Head(current).advance(advanceTip, 0, [], closeSelf), ...otherHeads],
        })
      } catch (error) {
        if (isFault(error) && error.fault.code === "head_fence_lost") return { kind: "fence-lost" }
        throw error
      }
      execTip = advanceTip
      log.debug("call settled", () => {
        const decoded = decodeMessage(call.payload)
        return {
          head: headName,
          tool: decoded.role === "tool_call" ? decoded.tool : "",
          status: settled.role === "tool_result" ? settled.status : "",
        }
      })
      if (closeSelf) return { kind: "settled", tip: execTip, calls: calls.length, continuation: false }
    }

    return { kind: "settled", tip: execTip, calls: calls.length, continuation: calls.length > 0 }
  }

  /** §9.5/§10.18: `model/config` is one inline ModelConfig; it selects only a
   * composition-admitted model and can mint nothing. */
  private resolveConfig(bindings: ReturnType<typeof foldBindingView>): ModelConfig {
    for (const binding of bindings.values()) {
      if (classifyKey(binding.key).kind !== "model-config") continue
      const value = binding.value
      if (
        isJsonObject(value) &&
        isJsonObject(value["model"]) &&
        typeof value["model"]["provider"] === "string" &&
        typeof value["model"]["model"] === "string"
      ) {
        const model = { provider: value["model"]["provider"], model: value["model"]["model"] }
        return value["params"] !== undefined ? { model, params: value["params"] as JsonValue } : { model }
      }
    }
    return this.parts.config
  }

  /** §11.16/§18.2: ModelContext is pure JSON by its types, so one
   * canonical text round-trip scrubs every string in it; an unchanged
   * text keeps the composed object. */
  private redactContext(context: ModelContext): ModelContext {
    const redact = this.parts.redact
    if (redact === undefined || redact.empty) return context
    const text = JSON.stringify(context)
    const scrubbed = redact.text(text)
    return scrubbed === text ? context : (JSON.parse(scrubbed) as ModelContext)
  }
}
