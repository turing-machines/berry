import type { JsonValue } from "../../core/json.ts"
import { isJsonObject } from "../../core/json.ts"
import { type Fault, fault } from "../../core/fault.ts"
import { type BlockId, type Bytes, canonicalJsonBytes } from "../../core/codec.ts"
import type { StreamFraming } from "../../ports/process-bridge.ts"
import type { HeadName } from "../../core/names.ts"
import { type Block, BLOB_TYPE, MESSAGE_TYPE } from "../../core/block.ts"
import { decodeBlobPayload } from "../../core/blob.ts"
import { type MessagePart, type ToolStatus, type ToolTargets, decodeMessage } from "../../core/message.ts"
import { type BlockAddress, type Reading, readBlockAddress, resolveBlock } from "../../core/address.ts"
import type { HeadChange } from "../../ports/record-store.ts"
import type { BlobStore } from "../../ports/blob-store.ts"
import type { SystoolContract } from "../../aci/contract.ts"
import type { StepView } from "../step-view.ts"
import type { ProcessManager } from "../process-manager.ts"
import type { Capabilities, MachineConfig } from "../types.ts"

/** Admission context: what a systool may see while resolving its exact
 * targets against the StepView (§3, §5). */
export type AdmitContext = Readonly<{
  view: StepView
  head: HeadName
  capabilities: Capabilities
  processes: ProcessManager
  /** The assistant block emitted earlier in the same output, if any —
   * the omitted-address default (§10). */
  assistant: BlockId | undefined
}>

export type Admitted = Readonly<{
  targets: ToolTargets
  readings: readonly Reading[]
  /** Called after the call block exists, to extend the speculative view. */
  predict?: (view: StepView, callId: BlockId) => void
}>

export type ExecuteContext = Readonly<{
  view: StepView
  head: HeadName
  /** Current caller tip: results chain from here. */
  tip: BlockId
  call: Readonly<{ id: BlockId; tool: string; input: JsonValue; targets: ToolTargets }>
  signal: AbortSignal
  processes: ProcessManager
  blobs: BlobStore
  capabilities: Capabilities
  config: MachineConfig
  services: MachineServices
}>

/** Machine-side effects a systool handler cannot perform itself: they need
 * RecordStore commits, which only Machine composes. */
export interface MachineServices {
  /** Launch a persistent session for sys_exec: ProcessSession output flows
   * back to the launching Head as process blocks plus FIFO enqueues (§7).
   * `artifactType` is the declared media type of byte artifacts (§7). */
  launchPersistent(
    head: HeadName,
    call: BlockId,
    program: Bytes,
    args: readonly string[],
    framing?: StreamFraming,
    artifactType?: string,
  ): Promise<string>
}

/** What a successful systool execution commits: the exact postcondition
 * field, plus the RecordStore changes that must land atomically with it. */
export type ExecOutcome = Readonly<{
  extension: Readonly<{ [field: string]: JsonValue }>
  preBlocks?: readonly Block[]
  requiredParents?: readonly BlockId[]
  applyRefsSelf?: boolean
  headChanges?: readonly HeadChange[]
  /** sys_close on the invoking Head: the executor commits the result and
   * closure together and terminalizes only the other unfinished calls. */
  selfClose?: boolean
  /** Heads that gained input in this settlement and may need scheduling. */
  wake?: readonly HeadName[]
}>

/** A non-ok settlement with an explicit status (§3). Diagnostics ride as
 * FailedResult parts: the evidence the model needs at the point of failure
 * (process records, stderr, the exit) — a fault without its world breeds
 * confabulated diagnoses. */
export class SettleError extends Error {
  readonly status: Exclude<ToolStatus, "ok">
  readonly fault: Fault
  readonly parts?: readonly MessagePart[]
  readonly required?: readonly BlockId[]

  constructor(
    status: Exclude<ToolStatus, "ok">,
    f: Fault,
    diagnostics?: Readonly<{ parts: readonly MessagePart[]; required: readonly BlockId[] }>,
  ) {
    super(`${status}: ${f.code}`)
    this.name = "SettleError"
    this.status = status
    this.fault = f
    if (diagnostics !== undefined) {
      this.parts = diagnostics.parts
      this.required = diagnostics.required
    }
  }
}

export const indeterminate = (f: Fault): never => {
  throw new SettleError("indeterminate", f)
}

export type SystoolDef = Readonly<{
  contract: SystoolContract
  admit(ctx: AdmitContext, input: JsonValue): Promise<Admitted>
  execute(ctx: ExecuteContext): Promise<ExecOutcome>
}>

export const requireObjectInput = (input: JsonValue, tool: string): Readonly<{ [k: string]: JsonValue }> => {
  if (!isJsonObject(input)) {
    throw fault(`${tool}_input_invalid`, { expected: "a JSON object input", observed: typeof input })
  }
  return input
}

/** Resolve one requested address once, during admission (§5); handlers and
 * recovery consume the resulting pin and never re-resolve. */
export const resolveAt = async (
  ctx: AdmitContext,
  raw: JsonValue,
): Promise<Readonly<{ pin: BlockId; address: BlockAddress; readings: readonly Reading[] }>> => {
  const read = readBlockAddress(raw)
  const pin = await resolveBlock(ctx.view, read.value)
  return { pin, address: read.value, readings: read.readings }
}

/** The omitted-address default: the assistant block emitted earlier in the
 * same Step; with no such block it faults (§10). */
export const defaultAssistant = (ctx: AdmitContext, tool: string): BlockId => {
  if (ctx.assistant === undefined) {
    throw fault(`${tool}_no_default_target`, {
      expected: "an assistant block emitted earlier in this same output, or an explicit at address",
      mend: "emit the content first, or pass at: { block | ref }",
    })
  }
  return ctx.assistant
}

/**
 * Pipe byte materialization is deliberately narrow (§7): a blob becomes its
 * raw bytes; a message with exactly one text or JSON part becomes UTF-8 or
 * canonical JSON; one `block` part becomes raw bytes only when it targets a
 * blob. Everything else faults instead of being joined or coerced.
 */
export const materializePipeBytes = async (
  view: StepView,
  blobs: BlobStore,
  blockId: BlockId,
): Promise<Bytes> => {
  const block = await view.getBlock(blockId)
  if (block === undefined) throw fault("block_not_found", { block: blockId })
  if (block.type === BLOB_TYPE) {
    const descriptor = decodeBlobPayload(block.payload)
    const bytes = await blobs.get(descriptor.blob)
    if (bytes === undefined || bytes.byteLength !== descriptor.size) {
      throw fault("selected_blob_unavailable", { block: blockId, blob: descriptor.blob })
    }
    return bytes
  }
  if (block.type === MESSAGE_TYPE) {
    const message = decodeMessage(block.payload)
    if (message.role === "system" || message.role === "user" || message.role === "assistant") {
      if (message.parts.length === 1) {
        const part = message.parts[0]!
        if (part.kind === "text") return new TextEncoder().encode(part.text)
        if (part.kind === "json") return canonicalJsonBytes(part.value)
        if (part.kind === "block") {
          const target = await view.getBlock(part.block)
          if (target !== undefined && target.type === BLOB_TYPE) {
            return materializePipeBytes(view, blobs, target.id)
          }
        }
      }
    }
  }
  throw fault("pipe_bytes_invalid", {
    block: blockId,
    expected: "a blob block, or a message with exactly one text or JSON part, or one block part targeting a blob",
  })
}

/** Entry-content check shared by sys_run admission and prefix targets: a
 * system/user/assistant message, or a blob (§10). */
export const requireRunnableEntry = async (view: StepView, id: BlockId, tool: string): Promise<void> => {
  const block = await view.getBlock(id)
  if (block === undefined) throw fault("block_not_found", { block: id })
  if (block.type === BLOB_TYPE) return
  if (block.type === MESSAGE_TYPE) {
    const message = decodeMessage(block.payload)
    if (message.role === "system" || message.role === "user" || message.role === "assistant") return
    throw fault(`${tool}_target_invalid`, {
      block: id,
      expected: "a system/user/assistant message or a UTF-8 text blob",
      observed: message.role,
    })
  }
  throw fault(`${tool}_target_invalid`, {
    block: id,
    expected: "a system/user/assistant message or a UTF-8 text blob",
    observed: block.type,
  })
}

export const singleHeadChange = (change: HeadChange): readonly HeadChange[] => [change]
