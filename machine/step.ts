import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { asFault, fault, isFault, jsonOf } from "../core/fault.ts"
import type { BlockId } from "../core/codec.ts"
import { readDigestText, utf8Strict } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { BLOB_TYPE, Block as BlockClass, machineProvenance, MESSAGE_TYPE, modelProvenance, passProvenance } from "../core/block.ts"
import type { HeadName, ToolName } from "../core/names.ts"
import { toolNameFrom } from "../core/names.ts"
import type { HeadState } from "../core/head.ts"
import { HEAD_CLOSED, HEAD_UNKNOWN } from "../core/head.ts"
import type { HeadChange } from "../core/store-model.ts"
import { HEAD_FENCE_LOST } from "../core/store-model.ts"
import { PROCESS_FIELD, TREE_FIELD, decodeMessage, scrubObservedToolText } from "../core/message.ts"
import type { ToolCall, ToolTargets } from "../core/message.ts"
import { exposedBlockIds } from "../core/graph.ts"
import { foldMap, readSettledStore, SYS_STORE, WINDOW_AFTER_KEY } from "../core/store.ts"
import { decodeBlobRecord } from "../core/blob.ts"
import type { WindowBudget } from "../core/window.ts"
import type { RecordStore } from "../ports/record-store.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import type { Model, ModelConfig, ModelEvent, ModelRef } from "../ports/model.ts"
import { NO_CARRIER } from "../ports/model.ts"
import type { Log, Redactor } from "../ports/log.ts"
import { SILENT } from "../ports/log.ts"
import type { Clock } from "../ports/clock.ts"
import type { Meter } from "../ports/meter.ts"
import type { Announcement } from "../mmi/context.ts"
import type { DecodedPass } from "../mmi/decode.ts"
import { foldPass } from "../mmi/decode.ts"
import { KEY_UNKNOWN, StepView } from "./step-view.ts"
import { Head } from "./head.ts"
import { Carries } from "./carries.ts"
import { admitSystoolCall, admitUserCall, GRAPH_POINTER_PREFIX, hasAdmitter, readGraphPointer } from "./admission.ts"
import { compilePass } from "./compile.ts"
import { pointedInputFault, readDeclaredInput } from "./input-hints.ts"
import type { ToolEntry } from "../core/contracts.ts"
import type { SystoolTable } from "./systool-table.ts"
import type { SystoolHandler } from "./systools.ts"
import { settledPayload, mapCheckpointBlocks } from "./systools.ts"
import type { SettledCall } from "./settlement.ts"
import { composeCallSettlement } from "./settlement.ts"
import type { UserToolOutcome } from "./user-tools.ts"
import { branchSetup, calleeCloseChange, closeStrandedCallee } from "./user-tools.ts"
import { calleeNameFor, closureDelivery, restingAnswers, headNoteOf } from "./unfinished.ts"
import { runComputerTool } from "./computer-tool.ts"
import type { ProcessManager } from "./process-manager.ts"
import type { LivePump } from "./live.ts"
import { routeOf, TOOL_ROUTE_UNGRANTED } from "./projection.ts"
import { FOREIGN_FENCE_RETRY_LIMIT } from "./fence.ts"
import { sleepUnlessAborted } from "./sleep.ts"

/** docs/LIVE.md: the ONE shape of the admitted streaming selection —
 * composition states it, the door serves it (wire.ts `HeadsPage.live`)
 * and the brief derives from it; `language` is the line's BCP-47,
 * pinned machine-side because unpinned ASR auto-detects per utterance. */
export type LiveSelection = ModelRef & Readonly<{ language?: string }>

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
  /** §10.8: the client statements at composition time — a thunk,
   * because clients announce and vanish at runtime while the Step
   * stands. */
  announcements?: () => readonly Announcement[]
  budget?: WindowBudget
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
  /** §10.9/§10.14: the workspace root, stated in every brief — invisible
   * state where the model composes paths: a live model built a wrapper
   * on a GUESSED workspace root and burned three passes hunting the
   * real one. Composition supplies the same resolved path the Computer
   * operates in; absent, the brief states no workspace. */
  workspace?: string
  /** §10.20: the composition meter — every pass's usage reported at
   * stream end, the reading stated as the brief's gauge, the gate
   * consulted by the scheduler; absent, the machine runs unmetered. */
  meter?: Meter
  /** docs/LIVE.md: the live pump — pure byte-and-keyboard plumbing
   * beside the ONE stepper: a head whose resolved model streams (the
   * model's own card states `live`, §10.22) runs its pass through the
   * standing wire's `turn`; absent, a live model selection faults at
   * the generate refusal instead. */
  pump?: LivePump
  /** docs/LIVE.md: the composition's admitted streaming model, stated
   * in every brief — invisible state where the model looks (§9.1);
   * absent, the brief says nothing and no dial gesture is derivable. */
  liveModel?: LiveSelection
}>

export type StepOutcome =
  | Readonly<{ kind: "settled"; tip: BlockId; calls: number; continuation: boolean }>
  | Readonly<{ kind: "empty"; fault: Fault }>
  | Readonly<{ kind: "fence-lost" }>
  /** §10.13: a failed pass carries its class — `compile` faults are
   * deterministic for the StepView (an unchanged rerun ends identically
   * by construction), `output` faults depend on the sampled pass. The
   * ladder picks the rung from the class, never from guesswork. */
  | Readonly<{ kind: "fault"; phase: "compile" | "output"; fault: Fault }>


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
 * thunk over the live exec tip (§13.3): a barrier earlier in the same
 * output may have stored standing content since composition, and the callee's
 * clears must derive from what stands at dispatch, never a stale fold. */
type DispatchContext = Readonly<{
  call: Block
  admitted: ReturnType<typeof admitSystoolCall>
  view: StepView
  headName: HeadName
  userTools: ReadonlyMap<string, Extract<ToolEntry, { kind: "user" }>>
  map: () => ReturnType<typeof foldMap>
  signal: AbortSignal
  /** §7.5: the pass's own debt derivation — a sys_send to an owed
   * asker IS the answer and defaults one-way. */
  owed: ReadonlySet<string>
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

    // §10.13: a compile fault is deterministic for the StepView — it
    // returns as its class, never thrown into the wire rung where an
    // unchanged rerun would repeat identically and silently forever.
    let composed: Awaited<ReturnType<typeof compilePass>>
    try {
      composed = await compilePass(this.parts, state, snapshot)
    } catch (error) {
      if (isFault(error)) return { kind: "fault", phase: "compile", fault: error.fault }
      throw error
    }
    const { view, deliveries, userTools, config, context, hiddenSystools } = composed
    const prefix = state.inputQueue
    let chainTip = composed.chainTip


    const signal = runSignal ?? new AbortController().signal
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
      // docs/LIVE.md: ONE stepping mechanism for every model — the
      // modalities alone differ. A streaming model's turn IS a pass:
      // it rides the standing wire (the pump's cached session; the
      // door follows the modality) and folds, settles and dispatches
      // exactly like any chat pass — tools, endings, closures, all
      // the one machinery.
      const raw =
        this.parts.pump !== undefined && (await this.parts.model.card?.(config.model))?.live === true
          ? (await this.parts.pump.ensure(headName, config, context)).turn(context, modelAbort.signal)
          : this.parts.model.generate(config, context, modelAbort.signal)
      // The carrier (adapters/model/carrier.ts) already walled and
      // retried transport: the stream flows, ends, or faults — never
      // hangs — and transport weather never reaches this seam.
      const stream =
        observe === undefined
          ? raw
          : (async function* () {
              for await (const event of raw) {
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

    // §10.12 refined — THE SILENT SETTLEMENT: an empty answer to
    // DELIVERED input is the fault it always was (the delivery never
    // landed); an empty answer to your OWN results is the model
    // lawfully closing its run, and the silence LANDS as an empty
    // assistant block — the record's own fact, so recovery reads a
    // finished run (a runtime-only rest was re-run forever: the §16.5
    // walk saw trailing results and re-owed the continuation every
    // loop, and a restart would have done the same). One head, any
    // modality — the verdict is the pass's shape, never the model's
    // kind: a live vendor that said everything before its call owes
    // no generation for the toolResponse.
    const emptyPass = pass.text.length === 0 && pass.calls.length === 0 && pass.media.length === 0
    const silentRest = emptyPass && prefix.length === 0
    if (emptyPass && !silentRest) {
      return { kind: "empty", fault: { code: "model_empty_pass", detail: { head: headName } } }
    }

    // §5.9: blob bytes become durable before the commit referencing them.
    // §10.13: a fault while turning the sampled pass into blocks — an
    // oversized text, an oversized call input — is the `output` class: a
    // rerun samples anew, so it earns the empty pass's rung, never the
    // wire's silent forever.
    const descriptors: Block[] = []
    let assistant: Block | undefined
    const calls: { block: Block; admitted: ReturnType<typeof admitSystoolCall>; tool: string }[] = []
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

    if (pass.text.length > 0 || descriptors.length > 0 || silentRest) {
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
    // §14.1: a store value naming a pinned FILE hydrates its bytes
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
      const spelled = value.trim()
      const digest = readDigestText(spelled.startsWith(GRAPH_POINTER_PREFIX) ? spelled.slice(GRAPH_POINTER_PREFIX.length) : spelled)
      if (digest === undefined) continue
      const linked = view.block(digest.text as BlockId)
      if (linked === undefined || linked.type !== BLOB_TYPE) continue
      try {
        const record = decodeBlobRecord(linked.payload)
        const bytes = await this.parts.blobs.get(record.blob)
        storeBlobTexts.set(record.blob as string, utf8Strict.decode(bytes))
      } catch {
        // absent or binary bytes — the door states the world instead
      }
    }
    const preparedCalls: { toolText: string; input: JsonValue; admitted: ReturnType<typeof admitSystoolCall> }[] = []
    const facts = {
      ...(this.parts.providers === undefined ? {} : { providers: this.parts.providers }),
      ...(this.parts.signers === undefined ? {} : { signers: this.parts.signers }),
      ...(storeBlobTexts.size === 0 ? {} : { blobText: (blob: string) => storeBlobTexts.get(blob) }),
    }
    const admitOne = (decoded: (typeof bounded)[number], at: number): { toolText: string; input: JsonValue; admitted: ReturnType<typeof admitSystoolCall> } => {
      let tool: ToolName
      try {
        tool = toolNameFrom(decoded.tool)
      } catch {
        // §14.6: the inert variant keeps the observed name — scrubbed and
        // capped, never interpreted; the fault teaches the hint.
        return {
          toolText: scrubObservedToolText(decoded.tool),
          input: decoded.input,
          admitted: {
            targets: null,
            fault: {
              code: "tool_name_invalid",
              detail: {
                expected: "lowercase [a-z0-9_-], starting with a letter",
                hint: "call a declared tool by its exact name",
              },
            },
          },
        }
      }
      if (this.parts.table.contract(tool) !== undefined) {
        // §14.3: a dialed-off instruction DOES NOT EXIST for
        // this head — dispatch honors the projection the model saw.
        // A hidden systool that still executed on a hallucinated
        // name made the dial a prompt filter instead of a right.
        if (hiddenSystools.has(tool as string)) {
          return {
            toolText: tool,
            input: decoded.input,
            admitted: {
              targets: null,
              fault: { code: "tool_ungranted", detail: { tool, hint: "this head's table dials the instruction off (tools/<name> = false); hand the work to the caller's wider line instead (sys_send)" } },
            },
          }
        }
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
          ? { role: "tool_call", tool: toolText, input, targets: null, fault: jsonOf(admitted.fault), ...counted }
          : { role: "tool_call", tool: toolText, input, targets: admitted.targets, ...counted }
      const block = BlockClass.create({
        type: MESSAGE_TYPE,
        payload,
        provenance: takeStamp(), // §10.10: the first call leads a call-only pass
        parents: [chainTip, ...exposedBlockIds(MESSAGE_TYPE, payload)],
      })
      view.addBlock(block)
      calls.push({ block, admitted, tool: toolText })
      chainTip = block.id
    }

    const firstDropped = droppedCalls[0]
    if (firstDropped !== undefined) {
      const overflowFault: Fault = {
        code: "pass_output_overflow",
        detail: {
          limit: limit ?? 0,
          dropped: droppedCalls.length,
          hint: "the pass emitted more calls than the composition limit; repeat the essential calls next pass",
        },
      }
      const overflowTool = scrubObservedToolText(firstDropped.tool)
      const payload: JsonValue = {
        role: "tool_call",
        tool: overflowTool,
        input: firstDropped.input,
        targets: null,
        fault: jsonOf(overflowFault),
      }
      const block = BlockClass.create({ type: MESSAGE_TYPE, payload, provenance: machineProvenance("overflow"), parents: [chainTip] })
      view.addBlock(block)
      calls.push({ block, admitted: { targets: null, fault: overflowFault }, tool: overflowTool })
      chainTip = block.id
    }
    } catch (error) {
      if (isFault(error)) return { kind: "fault", phase: "output", fault: error.fault }
      throw error
    }

    // §13.3: a spawned head is ONE-SHOT by default — a settled call-free
    // pass IS its ending: the same settlement closes the head and the
    // closure delivers that pass's words along the link (§6.7), one
    // atomic commit. The note is the one truth (headNoteOf): a daemon
    // stays open, a callee's note names no caller, main holds none —
    // three live lines ended with a finished report asleep in an open
    // head and a caller waiting on nothing before this law.
    const reader2 = (id: BlockId) => view.block(id)
    const restingWords = calls.length === 0 ? assistant : undefined
    const spawn = restingWords !== undefined ? headNoteOf(reader2, composed.map) : undefined
    const ending = spawn !== undefined && !spawn.wait
    // §6.7 + §7.5: the settlement's TAIL — the closure's last word to
    // the caller, and THE ASKED ANSWER RETURNS: the resting words to
    // every awaiting asker. Both derive from the same rest, ride the
    // one atomic commit, and recompose together on a foreign fence.
    const restTip = chainTip
    const tail = (heads: (n: typeof headName) => HeadState | undefined) => ({
      delivery: ending ? closureDelivery(reader2, heads, headName, restTip, composed.map) : undefined,
      answers:
        // Silence pays no debts — an empty answer is never relayed to
        // an asker; the debt stands until words exist.
        restingWords === undefined || silentRest
          ? undefined
          : restingAnswers(heads, headName, restingWords.id, restTip, composed.owed, ending ? (spawn?.caller as string | undefined) : undefined),
    })
    let { delivery, answers } = tail((n) => snapshot.head(n))
    if (answers !== undefined) chainTip = answers.tip

    // The settlement commit: one atomic act appends the prepared blocks,
    // dequeues the captured prefix and advances the Head (§16.1, §16.6)
    // — closing it on the one-shot ending, the delivery and the resting
    // answers riding along. A lost OWN fence stops silently; a lost
    // FOREIGN fence is a receiver moving under its enqueue — recomposed
    // from a fresh read, bounded, exactly as dispatch recomposes its
    // foreign closes. The tail blocks are content-addressed, so a
    // recomposition never moves the tip it already claimed.
    const log = this.parts.log ?? SILENT
    const passBlocks = [...descriptors, ...deliveries, ...(assistant === undefined ? [] : [assistant]), ...minted, ...calls.map((c) => c.block)]
    for (let attempt = 0; ; attempt++) {
      try {
        await records.commit({
          blocks: [...passBlocks, ...(delivery?.blocks ?? []), ...(answers?.blocks ?? [])],
          headChanges: [new Head(state).advance(chainTip, prefix.length, [], ending), ...(delivery?.changes ?? []), ...(answers?.changes ?? [])],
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
        ;({ delivery, answers } = tail((n) => at.head(n)))
        chainTip = answers?.tip ?? restTip // a receiver that closed shrinks the tail — the tip follows it
      }
    }
    // §18.5: the record speaks here and nothing between re-derives it.
    // `inputs` counts the queued inputs this pass consumed — a field
    // once named "landed" read as landed BLOCKS and sent a log reader
    // hunting for lost words on every continuation pass.
    log.info("settled", () => ({ head: headName, tip: chainTip, inputs: prefix.length, calls: calls.length, ...(ending ? { closed: true } : {}) }))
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
    // §14.8: a `serial: true` declaration makes every call to that tool
    // a barrier of one — a stateful counterpart observes model emission
    // order, so a click and a snapshot can never race behind a
    // clean-looking record. The spelled boolean reads (§17 Priors 2);
    // the declaration only NARROWS the fan-out, never widens it.
    const fansOut = (entry: { admitted: ReturnType<typeof admitSystoolCall>; tool: string }): boolean => {
      if (!isUserToolCall(entry)) return false
      const declared = userTools.get(entry.tool)?.descriptor
      if (!isJsonObject(declared)) return true
      return declared["serial"] !== true && declared["serial"] !== "true"
    }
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
      if (leading !== undefined && fansOut(leading)) {
        for (let next = calls[index + width]; next !== undefined && fansOut(next); next = calls[index + width]) width += 1
      }
      const batch = calls.slice(index, index + width)
      // §13.3: the map stands AS IT STANDS AT DISPATCH — a barrier
      // earlier in the same output has its result on the continuation.
      const dispatchTip = execTip
      const liveMap = (): ReturnType<typeof foldMap> => foldMap((id) => view.block(id), dispatchTip)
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
                  hint: "this call resolved a name through that call's predicted effect; re-emit it after the barrier succeeds",
                },
              },
            }
            const fixed: DispatchedCall = { payload, extraBlocks: [], otherHeads: [], closeSelf: false, recompose: async () => fixed }
            return Promise.resolve(fixed)
          }
          return this.dispatchCall({ call, admitted, view, headName, userTools, map: liveMap, signal, owed: composed.owed, ...(observe === undefined ? {} : { observe }) })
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
            const payload: JsonValue = { role: "tool_result", call: call.id, status: "fault", fault: jsonOf(error.fault) }
            const fixed: DispatchedCall = { payload, extraBlocks: [], otherHeads: [], closeSelf: false, recompose: async () => fixed }
            dispatched = fixed
            continue
          }
          for (const block of settlement.commit.blocks) view.addBlock(block)
          execTip = settlement.tip
          expected = { name: headName, tip: settlement.tip, epoch: expected.epoch + 1, status: "open", inputQueue: [] }
          // One reading of the outcome this frame composed — the barrier
          // verdict and the log line share it; nothing re-decodes the
          // settlement it just wrote (§18.5).
          const settledResult = decodeMessage(dispatched.payload)
          if (settledResult.role === "tool_result" && settledResult.status !== "ok") {
            failedBarriers.set(index + offset, settledResult.fault.code) // §14.7: dependents terminalize without execution
          }
          log.debug("call settled", {
            head: headName,
            tool: entry.tool,
            status: settledResult.role === "tool_result" ? settledResult.status : "",
          })
          // §8.4: compaction is the checkpoint's moment — THIS head's
          // boundary just moved, so the machine lays the whole fold
          // beside it. Only the call's OWN result decides: a callee's
          // branch-setup boundary pair rides sys_run's extraBlocks and
          // is the CHILD's boundary — scanning the whole commit once
          // laid a spurious caller checkpoint after every sys_run.
          // Cache, not law: a refused lay skips silently and the next
          // reader only walks farther; it never fails the pass.
          const compacted =
            !dispatched.closeSelf && readSettledStore(settlement.result, (id) => view.block(id))?.key === WINDOW_AFTER_KEY
          if (compacted) {
            const laid = mapCheckpointBlocks((id) => view.block(id), execTip)
            try {
              await records.commit({ blocks: [...laid.blocks], headChanges: [new Head(expected).advance(laid.tip, 0, [])] })
              for (const one of laid.blocks) view.addBlock(one)
              execTip = laid.tip
              expected = { name: headName, tip: laid.tip, epoch: expected.epoch + 1, status: "open", inputQueue: [] }
            } catch {
              // the fence moved or the store refused — the cache is optional
            }
          }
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
   * only with its result (§14.15), so a re-run re-reads the moved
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
    // The inert refusal every authority and admission failure reduces
    // to — fixed under recomposition, no side changes (§14.6/§14.9).
    const refuse = (failure: Fault): DispatchedCall =>
      still({
        payload: { role: "tool_result", call: call.id, status: "fault", fault: jsonOf(failure) },
        extraBlocks: [],
        otherHeads: [],
        closeSelf: false,
      })
    if (admitted.targets === null) return refuse(admitted.fault)
    const message = decodeMessage(call.payload) as ToolCall & { targets: ToolTargets }
    // §14.1/§17.4: only user admission pins `implementation`, and a user
    // tool can never wear a table name (tool_name_reserved) — the pin
    // alone decides the route.
    const userImplementation = message.targets["implementation"]
    if (userImplementation !== undefined) {
      let route: "model" | "computer"
      try {
        // §13.1: the bytes decide — dispatch holds them.
        route = await routeOf({ block: (id) => view.block(id), blobBytes: (blob) => this.parts.blobs.get(blob) }, userImplementation)
      } catch (error) {
        // §13.2: a broken fence faults as the call's own teaching — never
        // guessed into a route, never a crash out of dispatch.
        return refuse(asFault(error, "tool_implementation_invalid"))
      }
      if (route === "computer") {
        // §14.4: dispatch consumes the pin and rechecks authority.
        const manager = this.parts.manager
        if (manager === undefined) {
          return refuse({ code: TOOL_ROUTE_UNGRANTED, detail: { route: "computer" } })
        }
        const outcome = await runComputerTool({
          manager,
          snapshot: () => records.snapshot(),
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
                ...(outcome.detached === undefined ? {} : { [PROCESS_FIELD]: outcome.detached.process, detached: true }),
                ...(outcome.framed?.kind === "files" ? { files: outcome.framed.files } : {}),
                ...(outcome.framed?.kind === "tree" ? { [TREE_FIELD]: outcome.framed.manifest.id } : {}),
                // §14.13: the exit-data lane — a supervising tool's
                // recorded status is part of the ANSWER, stated on ok.
                ...(outcome.exit === undefined ? {} : { exit: outcome.exit as unknown as JsonValue }),
                ...(outcome.operation === undefined ? {} : { operation: outcome.operation as unknown as JsonValue }),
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
                fault: jsonOf(outcome.fault),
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
          const closure = closeStrandedCallee(await records.snapshot(), call.id, closeCause)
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
          signal: ctx.signal, // §7.10
        })
      } catch (error) {
        // §14.12: a throw out of the callee driver settles the call as
        // its fault and closes the stranded callee in the same commit.
        const payload: JsonValue = { role: "tool_result", call: call.id, status: "fault", fault: jsonOf(asFault(error, "tool_failed")) }
        const closure = closeStrandedCallee(await records.snapshot(), call.id, closeCause)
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
        : { role: "tool_result", call: call.id, status: "fault", fault: jsonOf(outcome.fault) }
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
      // Unreachable by construction (§17.3: the constructor refused any
      // granted contract without its handler) — a machine defect, never
      // a lawful-looking refusal; the narrow is for the index signature.
      throw fault("systool_handler_missing", { tool: message.tool })
    }
    try {
      const outcome = await handler({
        call,
        message,
        ownHead: headName,
        snapshot: () => records.snapshot(),
        block: (id) => view.block(id),
        map: ctx.map,
        signal: ctx.signal,
        hasActiveProcess: (h) => this.parts.manager?.hasActiveFor(h) ?? false,
        owed: ctx.owed,
      })
      // §14.9/§15.1: the success field comes from the tool's contract
      // inside settledPayload — a handler answering another field is
      // unrepresentable. §15.6/§15.8: an uncertain effect settles
      // indeterminate.
      const payload = settledPayload(call.id, message.tool, outcome)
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
      return refuse(asFault(error, "tool_failed"))
    }
  }

}

/** §10.13's redo rung mirrored for the callee (§14.11): an unfinished
 * pass must not close a callee holding accumulated work — bounded,
 * because the caller's own pass is waiting on this one. Transport
 * lives below the port (THE CARRIER). */
const WIRE_RETRY_LIMIT = 3
const WIRE_RETRY_BASE_MS = 200

export type CalleeDeps = Readonly<{
  records: RecordStore
  /** §16.2: parts re-enter only through a passed callback — the driver
   * steps the callee with the caller's own composer. */
  runStep: (head: HeadName) => Promise<StepOutcome>
  ownHead: HeadName
  call: Block
  tool: ToolName
  implementation: BlockId
  input: JsonValue
  /** §7.10: the Step signal propagates to user tools — an interrupted
   * caller stops stepping its callee instead of burning passes. */
  signal: AbortSignal
}>

/**
 * The Model-callee DRIVER (§14.11): a temporary Head branches at the
 * call block and is stepped to its completing pass. It lives HERE, in
 * the appender's own module — §16.1 THE STEP IS THE ONE APPENDER: the
 * birth commit and every driven pass land beside the caller's own
 * settlement, while user-tools.ts only composes. The first settled
 * pass producing an `assistant` block with no new calls completes the
 * invocation; an empty pass without one is a fault (§10.12). The
 * callee closes atomically with the caller's terminal result (§14.12).
 */
export const runUserTool = async (deps: CalleeDeps): Promise<UserToolOutcome> => {
  const name = calleeNameFor(deps.call.id) // §14.12/§6.6
  const setup = branchSetup(deps.call, deps.implementation, deps.input)
  await deps.records.commit({
    blocks: [...setup.blocks, setup.input],
    headChanges: [Head.create(name, setup.tip, [setup.input.id])],
  })
  const close = async (): Promise<HeadChange> => calleeCloseChange(await deps.records.snapshot(), name)

  let wireStrikes = 0
  let wireDelayMs = WIRE_RETRY_BASE_MS
  for (;;) {
    // §7.10: an interrupted caller stops here — the caller's own commit
    // then loses its fence and recovery settles the batch (§7.9).
    if (deps.signal.aborted) {
      return { ok: false, fault: { code: "call_interrupted", detail: { tool: deps.tool } }, close: await close() }
    }
    let outcome: StepOutcome
    try {
      outcome = await deps.runStep(name)
    } catch (error) {
      // §6.7: a callee that closed itself mid-batch answers as its own
      // closure, never as a caller crash.
      if (isFault(error) && (error.fault.code === HEAD_CLOSED || error.fault.code === HEAD_UNKNOWN)) {
        return { ok: false, fault: { code: "callee_closed", detail: { tool: deps.tool } }, close: undefined }
      }
      // §10.13 mirrored: the REDO rung — the carrier owns transport,
      // so what arrives is its terminal no_carrier (a stream that
      // failed after its first event) or an unclassified crash; the
      // callee's pass re-runs bounded, because a caller's own pass is
      // waiting on it.
      const failure = isFault(error) ? error.fault : { code: "model_transport", detail: String(error) }
      if ((failure.code === NO_CARRIER || !isFault(error)) && wireStrikes < WIRE_RETRY_LIMIT) {
        wireStrikes += 1
        await sleepUnlessAborted(wireDelayMs, deps.signal)
        wireDelayMs *= 2
        continue
      }
      throw error
    }
    wireStrikes = 0
    wireDelayMs = WIRE_RETRY_BASE_MS
    if (outcome.kind === "fence-lost") continue
    if (outcome.kind === "fault") {
      // the callee's deterministic fault is the caller's answer — the
      // callee has no scheduler ladder of its own (§14.11)
      return { ok: false, fault: outcome.fault, close: await close() }
    }
    if (outcome.kind === "empty") {
      return { ok: false, fault: { code: "callee_empty", detail: { tool: deps.tool } }, close: await close() }
    }
    if (outcome.calls > 0) continue // its own results return; the callee keeps stepping
    // §10.12/§16.3: a settled call-free pass IS the completing assistant
    // block — Step refused the empty pass before anything landed, so the
    // outcome's tip needs no re-read; the record was written this frame.
    return {
      ok: true,
      // §14.11: one pinned reference to the completing assistant block; the
      // exposure law (§4.7) makes the callee tip the result's second
      // parent — the only merge in the machine, with no second mechanism.
      parts: [{ kind: "block", block: outcome.tip }],
      close: await close(),
    }
  }
}
