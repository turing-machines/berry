import { type JsonValue } from "../core/json.ts"
import { type BlockId, type Bytes, canonicalJsonBytes } from "../core/codec.ts"
import { type HeadName, bindingKeyFrom } from "../core/names.ts"
import { type Block, PROCESS_TYPE, createBlock } from "../core/block.ts"
import { createHeadState, type HeadState } from "../core/head.ts"
import { foldBindingView } from "../core/binding-view.ts"
import { encodeProcessId } from "../core/process.ts"
import type { MessagePart } from "../core/message.ts"
import type { HeadChange, RecordStore } from "../ports/record-store.ts"
import type { BlobStore } from "../ports/blob-store.ts"
import type { PlannedCall } from "./admission.ts"
import type { StepView } from "./step-view.ts"
import type { ProcessManager } from "./process-manager.ts"
import type { SessionEnd, SessionSink } from "./process-session.ts"
import { SettleError } from "./systools/shared.ts"
import { programBytesOf } from "./systools/exec.ts"
import { isSafePath, treePayload } from "../aci/tree.ts"
import { bindPairBlocks, messageBlock } from "./changes.ts"
import { derivedToolHead } from "./history.ts"
import { machineProvenance, processProvenance, type MachineConfig } from "./types.ts"
import type { ProcessDelivery } from "./process-delivery.ts"
import { type Log, type Logger, nullLog } from "../ports/log.ts"
import type { StepResult } from "./turn.ts"

/**
 * HOW A USER TOOL RUNS AND SETTLES.
 *
 * A user tool is not a machine gesture: it is content the model bound and
 * named, and it runs by one of two roads — a prompt on a temporary Head,
 * or a program in Computer. This hides both roads and the one question
 * they answer: what a call's result IS when the work is done, refused, or
 * still going.
 *
 * It reaches back into the Step for the LLM road, and does it by a
 * CALLBACK: the caller passes `step`, never itself. A module that imported
 * the composer to drive it would close the cycle the composer exists to
 * open.
 *
 * THE LAWS:
 * - A callee Head is EQUIPPED, never inherited: the entry prompt stands as
 *   its prefix, every caller prefix and the invoked tool are cleared, and
 *   a window boundary cuts the setup itself out of its view. Isolation is
 *   the design — a callee that could see its caller's standing rules would
 *   answer as the caller.
 * - The invocation completes on the first Step that settled every nested
 *   call and produced an assistant block without new calls (§9). A
 *   quiescent pass without an answer is a fault: silence is not a result.
 * - A CALL IS A WAIT, NOT A LEASH. A process outliving the call's budget
 *   DETACHES onto the persistent delivery — the one mechanism every daemon
 *   is born from. Killing it would murder the very work the call was for;
 *   waiting on would hang the line.
 * - Diagnostics ride on every non-ok settlement: the recorded output IS
 *   the evidence at the point of failure, and a bare exit code breeds
 *   confabulated diagnoses on the other side of the fault.
 * - Only `code: 0, signal: null` completes a program: every other exit is
 *   a fault that keeps its output.
 */
export type UserToolDeps = Readonly<{
  records: RecordStore
  blobs: BlobStore
  processes: ProcessManager
  delivery: ProcessDelivery
  config: MachineConfig
  /** The composer's own Step, inverted: the LLM road drives a temporary
   * Head by running Steps on it, and must not import the composer to do
   * so. */
  step: (head: HeadName, signal: AbortSignal) => Promise<StepResult>
  currentHead: (name: HeadName) => Promise<HeadState | undefined>
  /** The diagnostic plane (§10). */
  log?: Log
}>

/** What a settled invocation hands back to the caller's result block. */
export type UserToolOutcome = Readonly<{
  extension: Readonly<{ [k: string]: JsonValue }>
  required: readonly BlockId[]
  closes: readonly HeadChange[]
}>

export class UserTools {
  private readonly deps: UserToolDeps
  private readonly log: Logger

  constructor(deps: UserToolDeps) {
    this.deps = deps
    // The process lane's own channel: what launched, what it printed, and
    // whether it ended or outlived its call.
    this.log = (deps.log ?? nullLog).channel("machine.process")
  }

  /** The road this call takes was decided at admission; this only walks
   * it. */
  async run(
    view: StepView,
    caller: HeadState,
    call: PlannedCall & { kind: "user" },
    signal: AbortSignal,
  ): Promise<UserToolOutcome> {
    return call.route.kind === "llm"
      ? await this.runPrompt(view, call, signal)
      : await this.runProgram(view, caller, call, signal)
  }

  // ------------------------------------------------------------ the prompt

  private async runPrompt(
    view: StepView,
    call: PlannedCall & { kind: "user" },
    signal: AbortSignal,
  ): Promise<UserToolOutcome> {
    const callId = call.block.id
    const name = derivedToolHead(callId)
    const callerBindings = await foldBindingView(view.getBlock, callId)

    // Equip the callee: entry prompt, cleared caller prefix and invoked
    // tool, a window boundary that hides this setup, then the input.
    const blocks: Block[] = []
    let tip: BlockId = callId
    const entryPair = bindPairBlocks(
      tip,
      { key: bindingKeyFrom("prefix/task/entry"), at: { block: call.implementation } },
      call.implementation,
      "tool",
    )
    blocks.push(entryPair.call, entryPair.result)
    tip = entryPair.tip
    const callMessage = (await view.getBlock(callId))!
    const invokedTool = (callMessage.payload as { [k: string]: JsonValue })["tool"]
    for (const key of [...callerBindings.keys()].sort()) {
      const clearable =
        (key.startsWith("prefix/") && key !== "prefix/task/entry") || key === `tools/${String(invokedTool)}`
      if (!clearable) continue
      const pair = bindPairBlocks(tip, { key, value: null }, undefined, "tool")
      blocks.push(pair.call, pair.result)
      tip = pair.tip
    }
    const windowPair = bindPairBlocks(tip, { key: bindingKeyFrom("window/after"), at: { block: tip } }, tip, "tool")
    blocks.push(windowPair.call, windowPair.result)
    tip = windowPair.tip
    const inputBlock = messageBlock(
      {
        role: "user",
        parts: [
          { kind: "json", value: (callMessage.payload as { [k: string]: JsonValue })["input"] as JsonValue },
        ],
      },
      machineProvenance("tool"),
      tip,
    )
    blocks.push(inputBlock)
    tip = inputBlock.id

    await this.deps.records.commit({
      blocks,
      applyRefs: [],
      headChanges: [{ kind: "create", state: createHeadState(name, tip) }],
    })
    for (const block of blocks) view.addBlock(block)

    for (let step = 0; step < this.deps.config.toolStepLimit; step++) {
      if (signal.aborted) {
        throw new SettleError("cancelled", { code: "call_interrupted", detail: { call: callId } })
      }
      const result = await this.deps.step(name, signal)
      if (!result.ran) {
        throw new SettleError("fault", {
          code: "tool_llm_unavailable",
          detail: { head: name, expected: "a settled LLM pass" },
        })
      }
      if (result.assistant !== undefined && result.calls === 0) {
        const finalState = await this.deps.currentHead(name)
        if (finalState === undefined) break
        return {
          extension: { parts: [{ kind: "block", block: result.assistant }] as unknown as JsonValue },
          required: [finalState.tip],
          closes: [{ kind: "close", name, expectedEpoch: finalState.epoch }],
        }
      }
      if (!result.continueSelf && result.assistant === undefined) {
        throw new SettleError("fault", { code: "tool_quiescent_without_answer", detail: { head: name } })
      }
    }
    throw new SettleError("fault", {
      code: "tool_step_limit",
      detail: { head: name, limit: this.deps.config.toolStepLimit },
    })
  }

  // ----------------------------------------------------------- the program

  private async runProgram(
    view: StepView,
    caller: HeadState,
    call: PlannedCall & { kind: "user" },
    signal: AbortSignal,
  ): Promise<UserToolOutcome> {
    const callId = call.block.id
    const pid = encodeProcessId(caller.name, callId)
    const program = await programBytesOf(view, this.deps.blobs, call.implementation)

    // Bounded ordered process blocks, committed as they stream, without a
    // Head (§7). The same frames produce the ordered result parts.
    const recorded: { id: BlockId; kind: "text" | "json" | "bytes" | "file"; blob?: BlockId; path?: string }[] = []
    let terminal: BlockId | undefined
    const commitRecord = async (
      payload: JsonValue,
      extraParent?: Block,
      frame?: Readonly<{ kind: "text" | "json" | "bytes" | "file"; path?: string }>,
    ): Promise<void> => {
      const parents: BlockId[] = [callId]
      const blocks: Block[] = []
      if (extraParent !== undefined) {
        blocks.push(extraParent)
        parents.push(extraParent.id)
      }
      const record = createBlock({
        type: PROCESS_TYPE,
        payload,
        provenance: processProvenance(pid),
        parents,
      })
      blocks.push(record)
      await this.deps.records.commit({ blocks, applyRefs: [], headChanges: [] })
      view.addBlock(record)
      if (extraParent !== undefined) view.addBlock(extraParent)
      const event = (payload as { [k: string]: JsonValue })["event"]
      if (event === "exit" || event === "lost") {
        terminal = record.id
      } else {
        recorded.push({
          id: record.id,
          kind: frame?.kind ?? "text",
          ...(extraParent !== undefined ? { blob: extraParent.id } : {}),
          ...(frame?.path !== undefined ? { path: frame.path } : {}),
        })
      }
    }
    // The delivery target is swappable: a detach flips the same drain from
    // bounded call recording to the persistent per-frame path.
    let delivery: SessionSink = this.deps.delivery.sink(pid, commitRecord, call.mediaType)
    const sink: SessionSink = {
      frame: (frame) => delivery.frame(frame),
      end: (end) => delivery.end(end),
    }

    const launched = Date.now()
    this.log.info("launch", { process: pid, framing: call.framing, bytes: program.byteLength })
    const session = await this.deps.processes.launch(
      pid,
      program,
      [],
      this.deps.config.bridgeFactory?.(call.framing),
      sink,
    )
    const onAbort = (): void => {
      // Cancellation requests termination; the drain continues to exit (§4).
      void session.stop()
    }
    if (signal.aborted) onAbort()
    else signal.addEventListener("abort", onAbort, { once: true })

    try {
      const input = canonicalJsonBytes((call.block.payload as { [k: string]: JsonValue })["input"] as JsonValue)
      await session.writeStdin(input, signal)
      await session.closeStdin()
    } catch {
      await session.stop()
    }

    const buildParts = (): MessagePart[] => {
      const parts: MessagePart[] = recorded.map((r) =>
        (r.kind === "bytes" || r.kind === "file") && r.blob !== undefined
          ? { kind: "block", block: r.blob }
          : { kind: "block", block: r.id },
      )
      if (terminal !== undefined) parts.push({ kind: "block", block: terminal })
      return parts
    }

    const budget = this.deps.config.toolProcessBudgetMs
    let outcome: SessionEnd | "budget"
    if (budget === undefined) {
      outcome = await session.done
    } else {
      let timer: ReturnType<typeof setTimeout> | undefined
      outcome = await Promise.race([
        session.done,
        new Promise<"budget">((resolve) => {
          timer = setTimeout(() => resolve("budget"), budget)
        }),
      ])
      clearTimeout(timer)
    }
    if (outcome === "budget") {
      if (!signal.aborted) {
        delivery = this.deps.delivery.persistent(caller.name, callId, pid, call.mediaType)
        signal.removeEventListener("abort", onAbort)
        const parts = buildParts()
        // The one transition an operator MUST see: a call that became a
        // daemon. The screen shows a settled call either way, and the
        // difference is a process still alive on the machine.
        this.log.warn("detached", { process: pid, budgetMs: budget, frames: recorded.length })
        return {
          extension: { parts: parts as unknown as JsonValue, process: pid, detached: true },
          required: recorded.map((r) => r.id),
          closes: [],
        }
      }
      // An interrupt was already requested: the stop is in flight, so the
      // exit is near — settle the call from its true end.
      outcome = await session.done
    }
    const end = outcome
    this.log.info("exited", () => ({
      process: pid,
      ms: Date.now() - launched,
      frames: recorded.length,
      ...(end.kind === "exit" ? { code: end.code, signal: end.signal } : { lost: true }),
    }))
    signal.removeEventListener("abort", onAbort)

    const parts = buildParts()
    const audit: BlockId[] = [...recorded.map((r) => r.id), ...(terminal !== undefined ? [terminal] : [])]
    const diagnostics = { parts, required: audit }

    if (signal.aborted) {
      throw new SettleError(
        "indeterminate",
        { code: "call_interrupted", detail: { call: callId, process: pid } },
        diagnostics,
      )
    }
    if (end.kind === "lost") {
      throw new SettleError("indeterminate", { code: "process_lost", detail: { process: pid } }, diagnostics)
    }
    if (end.code !== 0 || end.signal !== null) {
      throw new SettleError(
        "fault",
        { code: "tool_process_failed", detail: { process: pid, exit: end.code, signal: end.signal } },
        diagnostics,
      )
    }

    // NAMED FILES, per the launch declaration (§7). "files": each stands
    // as its own blob part at its place, and the exact `files` field pairs
    // every path with the block its bytes stand at — the ack that makes
    // "what you wrote is already a block" a fact in the author's hand, so
    // nothing is ever retyped across the workspace seam. "tree": they
    // gather under one minted manifest — a directory is one block. Failure
    // and detach paths above keep the loose parts either way: evidence
    // never vanishes into a tree that was not completely delivered.
    const files = recorded.flatMap((r) =>
      r.kind === "file" && r.blob !== undefined && r.path !== undefined ? [{ path: r.path, block: r.blob }] : [],
    )
    if (files.length === 0) {
      return { extension: { parts: parts as unknown as JsonValue }, required: audit, closes: [] }
    }
    const unsafe = files.filter((file) => !isSafePath(file.path)).map((file) => file.path)
    if (unsafe.length > 0) {
      throw new SettleError(
        "fault",
        {
          code: "tree_path_invalid",
          detail: { paths: unsafe, expected: "relative paths with no climbing, no root, no scheme" },
        },
        diagnostics,
      )
    }
    if (call.framing !== "tree") {
      return {
        extension: { parts: parts as unknown as JsonValue, files: files as unknown as JsonValue },
        required: audit,
        closes: [],
      }
    }
    const named = new Map<string, BlockId>()
    for (const file of files) named.set(file.path, file.block)
    const manifest = messageBlock(
      treePayload([...named].map(([path, block]) => ({ path, block }))) as never,
      machineProvenance("tree"),
      undefined,
    )
    await this.deps.records.commit({ blocks: [manifest], applyRefs: [], headChanges: [] })
    view.addBlock(manifest)
    const treeParts: MessagePart[] = []
    let placed = false
    for (const r of recorded) {
      if (r.kind === "file") {
        if (!placed) {
          treeParts.push({ kind: "block", block: manifest.id })
          placed = true
        }
        continue
      }
      treeParts.push(
        r.kind === "bytes" && r.blob !== undefined ? { kind: "block", block: r.blob } : { kind: "block", block: r.id },
      )
    }
    if (terminal !== undefined) treeParts.push({ kind: "block", block: terminal })
    return {
      extension: { parts: treeParts as unknown as JsonValue, tree: manifest.id },
      required: audit,
      closes: [],
    }
  }
}
