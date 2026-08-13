import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { asFault, isFault } from "../core/fault.ts"
import { fault } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { BLOB_TYPE, Block as BlockClass, machineProvenance, MESSAGE_TYPE, modelProvenance, passProvenance } from "../core/block.ts"
import type { HeadName } from "../core/names.ts"
import { toolNameFrom } from "../core/names.ts"
import type { HeadState } from "../core/head.ts"
import { HEAD_CLOSED, HEAD_UNKNOWN } from "../core/head.ts"
import type { RecordSnapshot } from "../core/store-model.ts"
import { HEAD_FENCE_LOST } from "../core/store-model.ts"
import { decodeMessage, scrubObservedToolText } from "../core/message.ts"
import type { ToolCall, ToolTargets } from "../core/message.ts"
import { exposedBlockIds } from "../core/graph.ts"
import { classifyKey, foldStoreView, inCanonicalKeyOrder, MODEL_CONFIG_KEY, readStoredJson, SYS_STORE } from "../core/store.ts"
import { decodeBlobRecord } from "../core/blob.ts"
import { effectiveBudget, foldWindow, measureWindow, windowBoundaryOf } from "../core/window.ts"
import type { WindowBudget } from "../core/window.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import type { Model, ModelConfig, ModelContext, ModelEvent, WindowMessage } from "../ports/model.ts"
import type { Log, Redactor } from "../ports/log.ts"
import { redactJson, SILENT } from "../ports/log.ts"
import type { Clock } from "../ports/clock.ts"
import type { Meter } from "../ports/meter.ts"
import { composeBrief, composeContext, projectPrefix } from "../mmi/context.ts"
import type { SurfaceStatement } from "../mmi/context.ts"
import { natureOf, projectParts, renderResult } from "../mmi/result-render.ts"
import type { DecodedPass } from "../mmi/decode.ts"
import { foldPass } from "../mmi/decode.ts"
import { KEY_UNKNOWN, StepView } from "./step-view.ts"
import { Head } from "./head.ts"
import { Carries } from "./carries.ts"
import { admitSystoolCall, admitUserCall, hasAdmitter, readGraphPointer, readModelConfigValue } from "./admission.ts"
import { pointedInputFault, readDeclaredInput } from "./input-hints.ts"
import type { ToolEntry } from "../core/contracts.ts"
import { COMPUTER_CAPABILITY } from "./systool-table.ts"
import type { SystoolTable } from "./systool-table.ts"
import type { SystoolHandler } from "./systools.ts"
import { settledPayload } from "./systools.ts"
import type { SettledCall } from "./settlement.ts"
import { composeCallSettlement } from "./settlement.ts"
import type { UserToolOutcome } from "./user-tools.ts"
import { closeStrandedCallee, runUserTool } from "./user-tools.ts"
import { calleeNameFor, closureDelivery, DELIVERY_OP, spawnNoteAt, spawnNoteOf } from "./unfinished.ts"
import { runComputerTool } from "./computer-tool.ts"
import type { ProcessManager } from "./process-manager.ts"
import { routeOf, TOOL_ROUTE_UNGRANTED } from "./projection.ts"
import { DEFAULT_MEDIA_BUDGET_BYTES, materializeDeliveries, materializeTrailing, mediaReader, pricePrefix, trailingExchange } from "./media.ts"
import { FOREIGN_FENCE_RETRY_LIMIT } from "./fence.ts"
import type { Walls } from "./walls.ts"
import { wallEvents } from "./walls.ts"

export type StepParts = Readonly<{
  records: RecordStore
  blobs: BlobStore
  model: Model
  config: ModelConfig
  table: SystoolTable
  handlers: Readonly<{ [tool: string]: SystoolHandler }>
  /** §10.18: the composition-admitted provider names — `model/config`
   * selects among their models; the write refuses a foreign provider.
   * Absent means unfenced (embedded rigs). */
  providers?: readonly string[]
  /** §15 sys_sign: the granted signer names — an unknown `signer`
   * refuses at admission. Absent means unfenced. */
  signers?: readonly string[]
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
  /** §10.14: the composition clock — the brief states its civil
   * reading, the machine's one time sense; absent, the brief states no
   * time (embedded rigs). Time never enters block identity. */
  clock?: Clock
  /** §10.9/§10.14: the bench root, stated in every brief — invisible
   * state where the model composes paths: a live model built a wrapper
   * on a GUESSED workspace root and burned three passes hunting the
   * real one. Composition supplies the same resolved path the Computer
   * operates in; absent, the brief states no bench. */
  bench?: string
  /** §10.20: the composition meter — every pass's usage reported at
   * stream end, the reading stated as the brief's gauge, the gate
   * consulted by the scheduler; absent, the machine runs unmetered. */
  meter?: Meter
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

/** §9.5/§10.5: a window block's price is its PROJECTED size — the same
 * derivation the wire will carry (historical form: no blob text), so
 * the measure and the request cannot disagree by reference expansion.
 * Anything unprojectable falls back to the stored measure. */
const projectedSizeOf = (read: (id: BlockId) => Block | undefined, block: Block, stored: (block: Block) => number): number => {
  if (block.type !== MESSAGE_TYPE) return stored(block)
  try {
    const message = decodeMessage(block.payload)
    if (message.role === "tool_call") return stored(block)
    if (message.role === "tool_result") return JSON.stringify(renderResult(read, message)).length
    return JSON.stringify(projectParts(read, message.parts)).length
  } catch {
    return stored(block)
  }
}

/** What the composer tells a surface (§10.6): a part beside it, entered
 * through a passed callback (§16.2). The RUNNING head stamps its own
 * name on every report — a callee's Step reports as the callee, so a
 * caller's channel can never carry another head's words: a live glass
 * painted the callee's report as the caller's streaming bubble, watched
 * it vanish at settlement and read the caller's own answer as a second
 * print. `idle` states a driven callee's end — its channel clears. */
export type StepObserver = (
  head: HeadName,
  seen: Readonly<{ kind: "event"; event: ModelEvent }> | Readonly<{ kind: "phase"; phase: "tool" | "idle" }>,
) => void

/** One barrier's dispatch inputs, bundled so a foreign fence loss can
 * re-derive the settlement from the same admitted facts. `store` is a
 * thunk over the live exec tip (§14.11): a barrier earlier in the same
 * output may have stored `prefix/*` since composition, and the callee's
 * clears must derive from what stands at dispatch, never a stale fold. */
type DispatchContext = Readonly<{
  call: Block
  admitted: ReturnType<typeof admitSystoolCall>
  view: StepView
  headName: HeadName
  userTools: ReadonlyMap<string, Extract<ToolEntry, { kind: "user" }>>
  store: () => ReturnType<typeof foldStoreView>
  signal: AbortSignal
  observe?: StepObserver
}>

type DispatchedCall = SettledCall & Readonly<{ recompose: () => Promise<DispatchedCall> }>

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
    // a tool that dispatches tool_ungranted; one without its admitter
    // would project a tool whose every call settles tool_unknown —
    // declaration and dispatch may never observe different grants, so
    // composition refuses both here.
    for (const contract of parts.table.contracts()) {
      if (parts.handlers[contract.name as string] === undefined) {
        throw fault("systool_handler_missing", { tool: contract.name })
      }
      if (!hasAdmitter(contract.name)) {
        throw fault("systool_admitter_missing", { tool: contract.name })
      }
    }
    this.parts = parts
  }

  async run(headName: HeadName, runSignal?: AbortSignal, observe?: StepObserver): Promise<StepOutcome> {
    const { records } = this.parts
    const snapshot = await records.snapshot()
    const state = snapshot.head(headName)
    if (state === undefined) throw fault(HEAD_UNKNOWN, { head: headName })
    if (state.status !== "open") throw fault(HEAD_CLOSED, { head: headName })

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
    const { view, deliveries, userTools, config, context } = composed
    const prefix = state.inputQueue
    let chainTip = composed.chainTip

    const signal = runSignal ?? this.parts.signal ?? new AbortController().signal
    // §10.11: the provider request runs under its own controller chained
    // to the Step signal. A wall must be able to reject a wedged provider
    // read — without its own abort, `model_timeout` could never escape a
    // hung stream and the head would show "working" forever.
    const modelAbort = new AbortController()
    const abortModel = (): void => modelAbort.abort()
    if (signal.aborted) modelAbort.abort()
    else signal.addEventListener("abort", abortModel, { once: true })
    let pass!: DecodedPass
    try {
      const raw = this.parts.model.generate(config, context, modelAbort.signal)
      const walled = this.parts.walls === undefined ? raw : wallEvents(raw, this.parts.walls, abortModel)
      const stream =
        observe === undefined
          ? walled
          : (async function* () {
              for await (const event of walled) {
                observe(headName, { kind: "event", event })
                yield event
              }
            })()
      pass = await foldPass(stream)
    } finally {
      signal.removeEventListener("abort", abortModel)
      modelAbort.abort() // the pass ended either way; nothing may keep a provider read pending
    }

    // §10.20: spent is spent — the meter hears the provider's word the
    // moment the stream ends, before any commit can fail or fence-lose.
    if (pass.usage !== null) this.parts.meter?.record(config.model, pass.usage)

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
    // §8.2: the content blocks the value readers minted — committed with
    // their calls, deduplicated by identity.
    const minted: Block[] = []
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

    // §10.10: one pass stamps exactly one block — its leading model
    // block carries the resolved ModelRef and the provider's usage in
    // provenance, so accounting folds never double-count. The assistant
    // leads when it exists; a call-only pass stamps its first call.
    let stamp = passProvenance(config.model, pass.usage)
    const takeStamp = (): typeof modelProvenance => {
      const taken = stamp
      stamp = modelProvenance
      return taken
    }

    if (pass.text.length > 0 || descriptors.length > 0) {
      const parts = [
        ...(pass.text.length > 0 ? [{ kind: "text", text: pass.text }] : []),
        ...descriptors.map((d) => ({ kind: "block", block: d.id })),
      ]
      assistant = BlockClass.create({
        type: MESSAGE_TYPE,
        payload: { role: "assistant", parts },
        provenance: takeStamp(),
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

    // §16.1/§8.3: one output admits as a SET — targets resolve against
    // the whole batch, never the emission prefix, so order inside one
    // output carries no protocol. Every call first admits in emission
    // order; then calls refused only for a name another call of this
    // output mints re-admit until nothing more resolves. An admitted
    // call keeps its emission-order reading — the set round widens
    // resolution, it never re-reads what already admitted. Settlement
    // still executes in emission order (§14.8); a forward resolution
    // rides §14.7 as its barrier's dependent.
    // §14.5: a store value naming a pinned FILE hydrates its bytes
    // BEFORE the sync admission door — write_file's own ack teaches
    // "store it" over the files-field id, and a live model obeying it
    // was refused twice into retyping its whole descriptor inline.
    // Bytes are content-addressed, so the door stays a pure function
    // of the record; binary or absent bytes simply stay unhydrated and
    // the door states the world.
    const storeBlobTexts = new Map<string, string>()
    for (const decoded of bounded) {
      if (decoded.tool !== (SYS_STORE as string)) continue
      const value = isJsonObject(decoded.input) ? decoded.input["value"] : undefined
      if (typeof value !== "string") continue
      const digest = value.trim().replace(/^graph:/, "")
      if (!/^sha256:[0-9a-f]{64}$/.test(digest)) continue
      const linked = view.block(digest as BlockId)
      if (linked === undefined || linked.type !== BLOB_TYPE) continue
      try {
        const record = decodeBlobRecord(linked.payload)
        const bytes = await this.parts.blobs.get(record.blob)
        storeBlobTexts.set(record.blob as string, new TextDecoder("utf-8", { fatal: true }).decode(bytes))
      } catch {
        // absent or binary bytes — the door states the world instead
      }
    }
    const preparedCalls: { toolText: string; input: JsonValue; admitted: ReturnType<typeof admitSystoolCall> }[] = []
    const admitOne = (decoded: (typeof bounded)[number], at: number): { toolText: string; input: JsonValue; admitted: ReturnType<typeof admitSystoolCall> } => {
      const facts = {
        ...(this.parts.providers === undefined ? {} : { providers: this.parts.providers }),
        ...(this.parts.signers === undefined ? {} : { signers: this.parts.signers }),
        ...(storeBlobTexts.size === 0 ? {} : { blobText: (blob: string) => storeBlobTexts.get(blob) }),
      }
      try {
        const tool = toolNameFrom(decoded.tool)
        if (this.parts.table.contract(tool) !== undefined) {
          return { toolText: tool, input: decoded.input, admitted: admitSystoolCall(view, tool, decoded.input, facts, at) }
        }
        const declared = userTools.get(tool)
        if (declared === undefined) {
          return { toolText: tool, input: decoded.input, admitted: { targets: null, fault: { code: "tool_ungranted", detail: { tool } } } }
        }
        // §14.4: the declared schema answers a defective input pointedly
        // before any engine runs — the machine already holds the descriptor.
        // §17 Priors 2 first: a lone value in a declared-array position
        // reads as the one-element list, and the healed form is what the
        // record stores and the engine receives.
        const schema = isJsonObject(declared.descriptor) ? (declared.descriptor["input"] as JsonValue) ?? null : null
        const input = readDeclaredInput(decoded.input, schema)
        const hint = pointedInputFault(tool, input, schema)
        return {
          toolText: tool,
          input,
          admitted: hint !== undefined ? { targets: null, fault: hint } : admitUserCall(view, declared.block, at),
        }
      } catch {
        // §14.6: the inert variant keeps the observed name — scrubbed and
        // capped, never interpreted; the fault teaches the mend.
        return {
          toolText: scrubObservedToolText(decoded.tool),
          input: decoded.input,
          admitted: {
            targets: null,
            fault: {
              code: "tool_name_invalid",
              detail: {
                expected: "lowercase [a-z0-9_-], starting with a letter",
                mend: "call a declared tool by its exact name",
              },
            },
          },
        }
      }
    }
    for (const [at, decoded] of bounded.entries()) {
      const entry = admitOne(decoded, at)
      if (entry.admitted.targets === null) view.discardAdmission(at) // §14.7: an inert call predicts nothing
      preparedCalls.push(entry)
    }
    for (let rounds = bounded.length; rounds > 0; rounds -= 1) {
      let progress = false
      for (const [at, decoded] of bounded.entries()) {
        const entry = preparedCalls[at]
        if (entry === undefined || entry.admitted.targets !== null) continue
        if (entry.admitted.fault.code !== KEY_UNKNOWN) continue
        view.discardAdmission(at)
        const again = admitOne(decoded, at)
        if (again.admitted.targets === null) view.discardAdmission(at)
        else progress = true
        preparedCalls[at] = again
      }
      if (!progress) break
    }

    // Minting stays emission order (§14.8): the record chain is the
    // output as spoken; §14.6: an inadmissible call commits with
    // targets: null and its exact fault. §8.2: the content blocks a
    // call's value reader minted commit with the call — deduplicated by
    // identity, because two calls minting one literal collapse into one
    // block — so no pin in `targets` can dangle.
    const mintedIds = new Set<string>()
    for (const [at, decoded] of bounded.entries()) {
      const { toolText, input, admitted } = preparedCalls[at] as { toolText: string; input: JsonValue; admitted: ReturnType<typeof admitSystoolCall> }
      if (admitted.targets !== null) {
        for (const block of admitted.minted ?? []) {
          if (!mintedIds.has(block.id)) {
            mintedIds.add(block.id)
            minted.push(block)
          }
        }
      }
      // §17 Priors 5: the first call carries the collapse count.
      const counted = decoded.repeated > 1 ? { repeated: decoded.repeated } : {}
      const payload: JsonValue =
        admitted.targets === null
          ? { role: "tool_call", tool: toolText, input, targets: null, fault: admitted.fault as unknown as JsonValue, ...counted }
          : { role: "tool_call", tool: toolText, input, targets: admitted.targets, ...counted }
      const block = BlockClass.create({
        type: MESSAGE_TYPE,
        payload,
        provenance: takeStamp(), // §10.10: the first call leads a call-only pass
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

    // §13.3: a spawned head is ONE-SHOT by default — a settled call-free
    // pass IS its ending: the same settlement closes the head and the
    // closure delivers that pass's words along the link (§6.7), one
    // atomic commit. The note is the one truth (spawnNoteOf): a daemon
    // stays open, a callee's note names no spawner, main holds none —
    // three live lines ended with a finished report asleep in an open
    // head and a spawner waiting on nothing before this law.
    const reader2 = (id: BlockId) => view.block(id)
    const spawn = calls.length === 0 && assistant !== undefined ? spawnNoteOf(reader2, composed.store) : undefined
    const ending = spawn !== undefined && !spawn.daemon
    let delivery = ending ? closureDelivery(reader2, (n) => snapshot.head(n), headName, chainTip, composed.store) : undefined

    // The settlement commit: one atomic act appends the prepared blocks,
    // dequeues the captured prefix and advances the Head (§16.1, §16.6)
    // — closing it on the one-shot ending, the delivery riding along. A
    // lost OWN fence stops silently; a lost FOREIGN fence is the
    // spawner moving under the delivery — recomposed from a fresh read,
    // bounded, exactly as dispatch recomposes its foreign closes.
    const log = this.parts.log ?? SILENT
    const passBlocks = [...descriptors, ...deliveries, ...(assistant === undefined ? [] : [assistant]), ...minted, ...calls.map((c) => c.block)]
    for (let attempt = 0; ; attempt++) {
      try {
        await records.commit({
          blocks: [...passBlocks, ...(delivery?.blocks ?? [])],
          headChanges: [new Head(state).advance(chainTip, prefix.length, [], ending), ...(delivery?.changes ?? [])],
        })
        break
      } catch (error) {
        if (!isFault(error) || error.fault.code !== HEAD_FENCE_LOST) throw error
        const detail = error.fault.detail
        const lost = isJsonObject(detail) ? detail["head"] : undefined
        if (lost === undefined || lost === (headName as string) || attempt >= FOREIGN_FENCE_RETRY_LIMIT) {
          return { kind: "fence-lost" } // §16.2: a lost own fence stops silently
        }
        const at = await records.snapshot()
        delivery = closureDelivery(reader2, (n) => at.head(n), headName, chainTip, composed.store)
      }
    }
    for (const change of delivery?.changes ?? []) {
      if (change.name !== headName) this.parts.wake?.(change.name) // §7.5: the delivered spawner becomes runnable
    }
    // §18.5: the record speaks here and nothing between re-derives it.
    log.info("settled", () => ({ head: headName, tip: chainTip, landed: prefix.length, calls: calls.length, ...(ending ? { closed: true } : {}) }))
    // §10.15: the pass's carry keys to its first minted call — returned
    // while the window still ends with this exchange; restart forgets.
    this.parts.carries?.keep(calls[0]?.block.id, pass.carry)

    // §14.8: every systool is an ordering barrier — results settle in
    // emission order, each committed under the locally tracked fence
    // (§16.2): the settlement put the Head at (chainTip, epoch+1) and
    // each barrier advances once from there, so an interrupt's epoch
    // bump (§7.7) fails the next commit instead of being absorbed by a
    // fresh read.
    if (calls.length > 0) observe?.(headName, { kind: "phase", phase: "tool" })
    let execTip = chainTip
    let expected: HeadState = { name: headName, tip: chainTip, epoch: state.epoch + 1, status: "open", inputQueue: [] }
    // §14.7: a failed barrier terminalizes its dependents without
    // execution — settled non-ok outcomes, tracked per emission index
    // (§8.3: dependencies are positional) and consulted before any
    // dispatch. A forward dependency — a call earlier in emission that
    // resolved through a later barrier's prediction — executes first by
    // §14.8; its pin is a real admitted resolution either way.
    const failedBarriers = new Map<number, string>()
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
      // §14.11: the callee's clears derive from what stands at dispatch.
      const dispatchTip = execTip
      const liveStore = (): ReturnType<typeof foldStoreView> => foldStoreView((id) => view.block(id), dispatchTip)
      const dispatchedBatch = await Promise.all(
        batch.map(({ block: call, admitted }) => {
          const barrier = admitted.targets !== null ? admitted.dependsOn?.find((at) => failedBarriers.has(at)) : undefined
          if (barrier !== undefined) {
            // §14.7/§8.2: the prediction this call resolved through never
            // came true — it settles without any engine running.
            const payload: JsonValue = {
              role: "tool_result",
              call: call.id,
              status: "fault",
              fault: {
                code: "barrier_failed",
                detail: {
                  barrier: calls[barrier]?.block.id ?? null,
                  code: failedBarriers.get(barrier) as string,
                  mend: "this call resolved a name through that call's predicted effect; re-emit it after the barrier succeeds",
                },
              },
            }
            const fixed: DispatchedCall = { payload, extraBlocks: [], otherHeads: [], closeSelf: false, recompose: async () => fixed }
            return Promise.resolve(fixed)
          }
          return this.dispatchCall({ call, admitted, view, headName, userTools, store: liveStore, signal, ...(observe === undefined ? {} : { observe }) })
        }),
      )
      for (const [offset, first] of dispatchedBatch.entries()) {
        const entry = batch[offset]
        if (entry === undefined) break
        const call = entry.block
        let dispatched = first
        // §14.15: one recomposition as the call's own fault when the
        // store refuses the settlement whole; a second refusal is a
        // truly broken store.
        let inertized = false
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
            closeCause: { code: HEAD_CLOSED, detail: { head: headName } },
          })
          try {
            await records.commit(settlement.commit)
          } catch (error) {
            if (!isFault(error)) throw error
            if (error.fault.code === HEAD_FENCE_LOST) {
              const detail = error.fault.detail
              const lost = isJsonObject(detail) ? detail["head"] : undefined
              if (lost === undefined || lost === (headName as string) || attempt >= FOREIGN_FENCE_RETRY_LIMIT) {
                return { kind: "fence-lost" } // §16.2: our lost fence stops silently
              }
              // §7.5: a foreign fence is not ours — the target moved between
              // the handler's read and this commit. Only the foreign truth
              // recomposes; the own advance stands, so the message is never
              // lost and the call never strands.
              dispatched = await dispatched.recompose()
              continue
            }
            // §14.15: the store refused the settlement whole — the
            // operation must not half-apply, so the call settles as its
            // own terminal fault with every side change dropped (the
            // failed Head creation, the extra blocks); only the fence
            // advance rides. A name race's loser settles
            // `head_name_reused` here instead of wedging the head and
            // bricking boot.
            if (inertized) throw error
            inertized = true
            const payload: JsonValue = { role: "tool_result", call: call.id, status: "fault", fault: error.fault as unknown as JsonValue }
            const fixed: DispatchedCall = { payload, extraBlocks: [], otherHeads: [], closeSelf: false, recompose: async () => fixed }
            dispatched = fixed
            continue
          }
          for (const block of settlement.commit.blocks) view.addBlock(block)
          for (const changed of settlement.commit.headChanges) {
            if (changed.name !== headName) this.parts.wake?.(changed.name) // §7.5: an idle target becomes runnable
          }
          execTip = settlement.tip
          expected = { name: headName, tip: settlement.tip, epoch: expected.epoch + 1, status: "open", inputQueue: [] }
          const settledResult = decodeMessage(settlement.result.payload)
          if (settledResult.role === "tool_result" && settledResult.status !== "ok") {
            failedBarriers.set(index + offset, settledResult.fault.code) // §14.7: dependents terminalize without execution
          }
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
      let route: "model" | "computer"
      try {
        // §13.1: the bytes decide — dispatch holds them.
        route = await routeOf({ block: (id) => view.block(id), blobBytes: (blob) => this.parts.blobs.get(blob) }, userImplementation)
      } catch (error) {
        // §13.2: a broken fence faults as the call's own teaching — never
        // guessed into a route, never a crash out of dispatch.
        return still({
          payload: { role: "tool_result", call: call.id, status: "fault", fault: asFault(error, "tool_implementation_invalid") as unknown as JsonValue },
          extraBlocks: [],
          otherHeads: [],
          closeSelf: false,
        })
      }
      if (route === "computer") {
        // §14.4: dispatch consumes the pin and rechecks authority.
        const manager = this.parts.manager
        if (manager === undefined) {
          return still({
            payload: { role: "tool_result", call: call.id, status: "fault", fault: { code: TOOL_ROUTE_UNGRANTED, detail: { route: "computer" } } },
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
          // §14.13: pointer resolution reads the same view as the call
          pointer: (text) => readGraphPointer(view, text),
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
                // §14.13: the exit-data lane — a supervising tool's
                // recorded status is part of the ANSWER, stated on ok.
                ...(outcome.exit === undefined ? {} : { exit: outcome.exit as unknown as JsonValue }),
                // §14.13: what the stdin pipe carried — the closure
                // measure under the closure form; a failed call carries
                // the same fact inside its fault detail instead, because
                // the failed-result shape is closed (§14.9).
                ...(outcome.payload === undefined ? {} : { payload: { closure: { ...outcome.payload.closure } } }),
                // §14.13: the insertions the machine performed on the
                // input document — the ack's WORLD: which text actually
                // reached the program (a digest in a path field once
                // silently became 1587 chars of source).
                ...(outcome.materialized === undefined ? {} : { materialized: outcome.materialized as unknown as JsonValue }),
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
      const closeCause: Fault = { code: HEAD_CLOSED, detail: { head: headName } }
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
          callerStore: ctx.store,
          read: (id) => view.block(id),
          signal: ctx.signal, // §7.10
        })
      } catch (error) {
        // §14.12: a throw out of the callee driver settles the call as
        // its fault and closes the stranded callee in the same commit.
        const payload: JsonValue = { role: "tool_result", call: call.id, status: "fault", fault: asFault(error, "tool_failed") as unknown as JsonValue }
        const closure = await closeStrandedCallee(records, call.id, closeCause)
        return { payload, extraBlocks: closure.blocks, otherHeads: closure.changes, closeSelf: false, recompose: recomposeClose(payload) }
      } finally {
        // The driver returned — however. The callee's channel states its
        // end, so no closed head keeps a busy register.
        ctx.observe?.(calleeNameFor(call.id), { kind: "phase", phase: "idle" })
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
        block: (id) => view.block(id),
        store: ctx.store,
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
   * ModelContext — deliveries prepared uncommitted, StoreView folded
   * from the captured tip, prefix, tools, config and Window projected.
   * Deterministic for the StepView (§16.7); every fault it throws is
   * the `compose` class of §10.13. */
  private async compose(state: HeadState, snapshot: RecordSnapshot) {
    // §8.2: the head's standing store folds ONCE from the captured tip
    // and lives inside the StepView — admission's resolveKey and
    // composition read the same table. A view built before the fold
    // answered key_unknown for a tool that stood, projected and ran on
    // a live trajectory, and the model lost its read-back loop.
    const standingStore = foldStoreView((id) => snapshot.block(id), state.tip)
    const view = new StepView(snapshot, standingStore)

    // §7.3: the captured queue prefix becomes chained first-parent user
    // blocks, prepared before the provider call and committed only with
    // the settlement (§7.4).
    const deliveries: Block[] = []
    let chainTip: BlockId = state.tip
    for (const queued of state.inputQueue) {
      const delivery = BlockClass.create({
        type: MESSAGE_TYPE,
        payload: { role: "user", parts: [{ kind: "block", block: queued }] },
        provenance: machineProvenance(DELIVERY_OP),
        parents: [chainTip, queued],
      })
      view.addBlock(delivery)
      deliveries.push(delivery)
      chainTip = delivery.id
    }

    // §16.1: the one standing fold, shared with admission.
    const reader = (id: BlockId) => view.block(id)
    // §9.1/§10.5: the config resolves before projection, and the
    // adapter states the selected model's input modalities — its own
    // zoo knowledge; the §10.3 media decision (machine/media.ts, a part
    // beside the composer per §16.2) consults that answer.
    const config = this.resolveConfig(standingStore, reader)
    const modalities = this.parts.model.modalities === undefined ? undefined : await this.parts.model.modalities(config.model)

    // §9.4: the window/after boundary with its establishing pair — the
    // one shared derivation from the head's own store.
    const boundary = windowBoundaryOf(standingStore)

    // §9.5: the wall follows the resolved model — the adapter declares
    // the selected model's context length (the same zoo-knowledge law
    // as modalities above), composition converts by its own measure,
    // and the lesser ceiling cuts. Switching model/config switches the
    // wall with it; a silent adapter leaves the fallback standing.
    const declaredContext =
      this.parts.budget?.perToken === undefined || this.parts.model.contextWindow === undefined
        ? undefined
        : await this.parts.model.contextWindow(config.model)
    // §9.5/§10.5: the measure prices the PROJECTION the wire will carry,
    // never the stored payload — a stored result holds compact part PINS
    // while projection expands each pin to its full inline text: a live
    // bash result holding hundreds of small line-buffered frames measured
    // kilobytes and shipped 3.3 MB past a 400k wall, and the provider's
    // deterministic refusal retried for twenty-four minutes.
    const base = this.parts.budget
    const budget =
      base === undefined
        ? undefined
        : effectiveBudget({ ...base, sizeOf: (block: Block) => projectedSizeOf(reader, block, base.sizeOf) }, declaredContext)

    const windowBlocks = [...foldWindow(reader, state.tip, boundary, budget), ...deliveries]

    // §10.5: materialized text pays the WINDOW budget — one pool, the
    // effective ceiling minus the composed blocks, drawn by every text
    // lane below in standing-before-incidental order; the same measure
    // that cut the window prices what the request will actually carry,
    // so the provider's wall can never be met first (a 4.5 MB fetched
    // page once rode past a 400k wall inside a 300-char envelope).
    const fill = budget === undefined ? undefined : measureWindow(windowBlocks, budget)
    const textPool = fill === undefined ? undefined : { remaining: Math.max(0, fill.max - fill.size) }
    const poolStart = textPool?.remaining ?? 0
    const media = mediaReader({
      modalities,
      budgetBytes: this.parts.mediaBudgetBytes ?? DEFAULT_MEDIA_BUDGET_BYTES,
      ...(textPool === undefined ? {} : { textPool }),
      blobBytes: (blob) => this.parts.blobs.get(blob),
    })

    // §10.4/§10.5: STANDING text draws the pool FIRST — prefix entries
    // (blob or literal), then the user tool declarations, then the
    // store listing: the head's own chosen control text; incidental
    // output never starves it.
    const priced = await pricePrefix(standingStore, reader, (blob) => this.parts.blobs.get(blob), textPool, budget?.sizeOf)

    const projection = this.parts.table.project(standingStore, reader)
    // Dispatch keeps the whole declared map, so a call against an
    // omitted route still answers with its precise fault (§14.4).
    const userTools = new Map<string, Extract<ToolEntry, { kind: "user" }>>(
      projection.tools.flatMap((t) => (t.entry.kind === "user" ? [[t.tool as string, t.entry]] : [])),
    )
    const computerGranted = this.parts.table.grants(COMPUTER_CAPABILITY)
    // §14.4: projection omits an ungranted route — a computer-routed
    // declaration never projects on a machine without the capability;
    // the notice teaches instead of a dead tool. §13.1: composition
    // holds the bytes, so the one reader answers truthfully here.
    const notices: Fault[] = [...projection.notices, ...priced.notices]
    const projectedTools: typeof projection.tools[number][] = []
    for (const t of projection.tools) {
      if (t.entry.kind === "user" && !computerGranted) {
        let route: "model" | "computer" | undefined
        try {
          route = await routeOf({ block: reader, blobBytes: (blob) => this.parts.blobs.get(blob) }, t.entry.block)
        } catch {
          route = undefined // an unresolvable pin projects; its call answers precisely
        }
        if (route === "computer") {
          notices.push({
            code: TOOL_ROUTE_UNGRANTED,
            detail: { tool: t.tool, route: "computer", mend: "this machine grants no Computer; the declaration stands but cannot run here" },
          })
          continue
        }
      }
      // §10.5/§14.4: a user declaration prices into the pool — an
      // over-window descriptor is omitted from projection with its
      // notice while dispatch keeps the route; the kernel's own
      // vectors (systools) never price, so the mending gestures
      // always stand.
      if (t.entry.kind === "user" && textPool !== undefined) {
        const chars = JSON.stringify(t.entry.descriptor).length
        if (chars > textPool.remaining) {
          notices.push({
            code: "tool_over_window",
            detail: {
              tool: t.tool as string,
              chars,
              window: textPool.remaining,
              mend: `re-store tools/${t.tool as string} with a leaner description and schema; the route still answers its calls`,
            },
          })
          continue
        }
        textPool.remaining -= chars
      }
      projectedTools.push(t)
    }

    // §10.9: the STORE region — every standing free key with its
    // nature, canonical order: the head's own memory index, stated
    // where the model looks so no call is ever burned re-discovering
    // what it already holds. The entry's block id rides beside the
    // nature — it is the linkable name a later value parameter speaks.
    // §10.5: the listing prices line by line in canonical order; a dry
    // pool elides the TAIL with a stated count, never a silently
    // shorter index.
    const listing = inCanonicalKeyOrder(standingStore)
      .filter((entry) => classifyKey(entry.key).kind === "free")
      .map((entry) => ({
        key: entry.key as string,
        nature: natureOf(reader, entry.block) ?? ({ block: entry.block } as JsonValue),
      }))
    let storeListing = listing
    if (textPool !== undefined) {
      const shown: typeof listing = []
      for (const line of listing) {
        const chars = JSON.stringify(line).length
        if (chars > textPool.remaining) break
        textPool.remaining -= chars
        shown.push(line)
      }
      if (shown.length < listing.length) {
        notices.push({
          code: "store_listing_elided",
          detail: {
            shown: shown.length,
            elided: listing.length - shown.length,
            mend: "the window is too full to state every standing key — compact (window/after) or clear stale keys; every key still stands in the record",
          },
        })
        storeListing = shown
      }
    }

    // §10.3/§10.15: the trailing exchange — the pass the next generation
    // is continuing. Its sys_load blob targets materialize; its carry
    // returns. Everything older stays compact and carries nothing.
    const trailing = trailingExchange(windowBlocks)
    const trailingUnits = await materializeTrailing(reader, trailing.results, media.materializeUnit)
    const trailingResultIds = new Set(trailing.results.map((b) => b.id))

    // §10.3/§10.5: the prepared-input region materializes its
    // attachments (§3.6) — the media decision's second region.
    const deliveryUnits = await materializeDeliveries(reader, deliveries, media.materializeUnit)

    const window: WindowMessage[] = windowBlocks.map((block) => {
      if (block.type !== MESSAGE_TYPE) throw fault("trajectory_invalid", { block: block.id, type: block.type })
      const message = decodeMessage(block.payload)
      // §10.2/§15.9: projection derives here, once, against the StepView —
      // the adapter renders it and never reads a store.
      if (message.role === "tool_call") return { id: block.id, message }
      if (message.role === "tool_result") {
        const rendered = trailingResultIds.has(block.id)
          ? renderResult(reader, message, (blob) => trailingUnits.blobText.get(blob))
          : renderResult(reader, message)
        const carried = trailingUnits.media.get(block.id)
        return { id: block.id, message, rendered, ...(carried === undefined ? {} : { media: carried }) }
      }
      const projected = projectParts(reader, message.parts)
      const units = deliveryUnits.get(block.id)
      return { id: block.id, message, projected: units === undefined ? projected : [...projected, ...units] }
    })

    const prefixEntries = projectPrefix(standingStore, {
      block: reader,
      blobText: (id) => priced.blobText.get(id),
      skipped: (key) => priced.skipped.has(key),
    })

    notices.push(...media.notices())

    // §10.9: the head's own LIVE spawned heads — every open head whose
    // standing prefix/head note names this one as spawner (§13.3), the
    // same invisible-state law as PROCESSES: a live spawner hand-kept a
    // store ledger of the four research lines it had launched because
    // nothing stated them. Derived from the snapshot alone (§8.4): the
    // note IS the link (§6.7), so a cleared note unlinks and a closed
    // head leaves the region by construction — nothing stored, nothing
    // to clean. A callee's law note names no spawner, so a driven
    // callee never appears on anyone's region.
    const spawned = snapshot.headsInNameOrder().flatMap((h) => {
      if (h.status !== "open" || h.name === state.name) return []
      const note = spawnNoteAt((id) => snapshot.block(id), h.tip)
      return note !== undefined && note.spawner === state.name ? [{ head: h.name as string, daemon: note.daemon }] : []
    })

    // §11.16 at the provider door: the whole composed context — pure
    // JSON by its types — passes the composition redactor through one
    // canonical text form, so a historic block a value leaked into
    // reads as its evidence mark with zero migration.
    const context = this.redactContext(
      composeContext({
        prefix: prefixEntries,
        store: storeListing,
        // §10.9: the head's own LIVE processes — invisible state stated
        // where the model looks, like STORE.
        processes: this.parts.manager?.liveFor(state.name) ?? [],
        spawned,
        surfaces: this.parts.surfaces?.() ?? [],
        window,
        brief: composeBrief(state.inputQueue.length > 0 ? "input" : "results", {
          clock: this.parts.clock?.(),
          bench: this.parts.bench,
          meter: this.parts.meter?.reading(),
          // §10.14: the fill is measured over the same blocks and the
          // same EFFECTIVE budget that cut the window (§9.5), PLUS the
          // §10.5 text the pool actually granted — the gauge states
          // what the request carries, so gauge, boundary and request
          // can never disagree and the stated max follows the model.
          window: fill === undefined ? undefined : { ...fill, size: fill.size + (poolStart - (textPool?.remaining ?? 0)) },
        }),
        tools: projectedTools,
        carry: this.parts.carries?.take(trailing.firstCall) ?? null, // §10.15
        notices,
      }),
    )

    return { view, deliveries, chainTip, userTools, config, context, store: standingStore }
  }

  /** §9.1/§10.18: `model/config` names one config block read by the
   * same reader the write door refused with (§8.2); it selects only a
   * composition-admitted model and can mint nothing. */
  private resolveConfig(store: ReturnType<typeof foldStoreView>, reader: (id: BlockId) => Block | undefined): ModelConfig {
    const entry = store.get(MODEL_CONFIG_KEY)
    const block = entry === undefined ? undefined : reader(entry.block)
    const read = block === undefined ? undefined : readModelConfigValue(readStoredJson(block))
    return read ?? this.parts.config
  }

  /** §11.16/§18.2: ModelContext is pure JSON by its types, so the one
   * canonical text round-trip scrubs every string in it. */
  private redactContext(context: ModelContext): ModelContext {
    return redactJson(this.parts.redact, context)
  }
}
