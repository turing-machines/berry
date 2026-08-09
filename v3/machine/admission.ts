import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import { asFault, fault, isFault } from "../core/fault.ts"
import { isMediaType } from "../core/blob.ts"
import { type BlockId, canonicalJsonText } from "../core/codec.ts"
import { type ToolName, toolNameFrom } from "../core/names.ts"
import type { Block, Provenance } from "../core/block.ts"
import { BLOB_TYPE, MESSAGE_TYPE } from "../core/block.ts"
import { decodeMessage } from "../core/message.ts"
import type { Reading } from "../core/address.ts"
import { resolveBlock } from "../core/address.ts"
import { type ToolEntry } from "../aci/context.ts"
import type { StreamFraming } from "../ports/process-bridge.ts"
import { type ActionRoute, deriveRoute } from "../aci/program.ts"
import type { SystoolTable } from "./systool-table.ts"
import type { StepView } from "./step-view.ts"
import type { ProcessManager } from "./process-manager.ts"
import type { Capabilities } from "./types.ts"
import type { SystoolDef } from "./systools/shared.ts"
import { messageBlock } from "./changes.ts"
import type { DecodedCall } from "../aci/types.ts"

/**
 * Call admission (§3): calls from one output are prepared in emission order.
 * ACI decodes; Machine resolves every graph input required by the selected
 * contract and pins it in `targets`. A syntactically decodable call whose
 * tool, input, authority or target cannot be admitted commits with
 * `targets: null` and the exact admission fault — inert forever.
 */
export type PlannedCall =
  | Readonly<{ kind: "sys"; block: Block; def: SystoolDef; readings: readonly Reading[] }>
  | Readonly<{
      kind: "user"
      block: Block
      route: ActionRoute
      implementation: BlockId
      /** Declared at the binding, pinned at admission — never in-band (§7). */
      framing: StreamFraming
      /** Declared type of the tool's whole-stream artifact, if any (§7). */
      mediaType?: string
      readings: readonly Reading[]
    }>
  | Readonly<{ kind: "rejected"; block: Block }>

export type AdmissionContext = Readonly<{
  view: StepView
  head: import("../core/names.ts").HeadName
  capabilities: Capabilities
  processes: ProcessManager
  table: SystoolTable
  entries: ReadonlyMap<ToolName, ToolEntry>
  assistant: BlockId | undefined
  provenance: Provenance
  /** WHO is calling (§7). The model by default; a rendered screen when the
   * act came from a surface, and then only tools that declared themselves
   * surface-callable may run — systools never do, decided here, where
   * systool-ness is decided. */
  by?: "model" | "surface"
}>

/**
 * The launch boundary resolves the artifact's declared media type (§7): a
 * fixed descriptor `mediaType` wins; `mediaTypeFrom` reads the named field
 * of THIS call's input. Absence is lawful (bytes default to octet-stream);
 * a present-but-malformed value refuses the call — mislabeled bytes are
 * permanent.
 */
const artifactTypeOf = (
  descriptor: Readonly<{ mediaType?: string; mediaTypeFrom?: string }>,
  input: JsonValue,
): string | undefined => {
  if (descriptor.mediaType !== undefined) return descriptor.mediaType
  const field = descriptor.mediaTypeFrom
  if (field === undefined) return undefined
  const raw = isJsonObject(input) ? input[field] : undefined
  if (raw === undefined) return undefined
  if (typeof raw !== "string" || !isMediaType(raw)) {
    throw fault("tool_media_type_invalid", {
      field,
      expected: '"type/subtype" naming the artifact bytes, e.g. "text/html"',
      observed: String(raw).slice(0, 80),
    })
  }
  return raw
}

const admitUser = async (
  ctx: AdmissionContext,
  entry: Extract<ToolEntry, { kind: "user" }>,
): Promise<Readonly<{ implementation: BlockId; route: ActionRoute }>> => {
  // The movable tools/* address resolves against the StepView now; dispatch
  // and recovery use this pin and never re-resolve (§9).
  const implementation = await resolveBlock(ctx.view, entry.at)
  const block = await ctx.view.getBlock(implementation)
  if (block === undefined) {
    throw fault("block_not_found", { block: implementation })
  }
  let message
  if (block.type === MESSAGE_TYPE) {
    const decoded = decodeMessage(block.payload)
    message = decoded.role === "system" || decoded.role === "user" || decoded.role === "assistant" ? decoded : undefined
    if (message === undefined) {
      throw fault("tool_implementation_invalid", {
        block: implementation,
        expected: "a system/user/assistant message or a blob",
      })
    }
  } else if (block.type !== BLOB_TYPE) {
    throw fault("tool_implementation_invalid", { block: implementation, observed: block.type })
  }
  const route = deriveRoute(block.type, message)
  if (route.kind === "computer" && !ctx.capabilities.computer) {
    // Projection omits an ungranted route (§9).
    throw fault("capability_missing", { capability: "computer" })
  }
  return { implementation, route }
}

/**
 * A pass's calls are metered before admission (§13). A degenerate
 * completion repeats one call without end — a live tape emitted 206
 * identical empty `sys_exec` calls in a single output — and each one would
 * mint a call block and a fault block on the eternal record, poisoning
 * every later window with 400+ blocks of zero information.
 *
 * Two laws, both stating what they did instead of hiding it: an identical
 * consecutive repeat collapses into its first call, which carries the
 * count; and the output is bounded, with the overflow named in one record.
 * Nothing is silently dropped — a truncation the model cannot see is the
 * same lie as a silent empty success.
 */
const meterCalls = (
  decoded: readonly DecodedCall[],
  limit: number,
): Readonly<{ calls: readonly Readonly<{ call: DecodedCall; repeats: number }>[]; dropped: number }> => {
  const metered: { call: DecodedCall; repeats: number }[] = []
  let dropped = 0
  for (const call of decoded) {
    const last = metered[metered.length - 1]
    if (last !== undefined && last.call.tool === call.tool && canonicalJsonText(last.call.input) === canonicalJsonText(call.input)) {
      last.repeats += 1
      continue
    }
    if (metered.length >= limit) {
      dropped += 1
      continue
    }
    metered.push({ call, repeats: 1 })
  }
  return { calls: metered, dropped }
}

export const admitCalls = async (
  ctx: AdmissionContext,
  decoded: readonly DecodedCall[],
  startTip: BlockId,
  limit = 32,
): Promise<Readonly<{ blocks: readonly Block[]; planned: readonly PlannedCall[]; tip: BlockId }>> => {
  const blocks: Block[] = []
  const planned: PlannedCall[] = []
  let tip = startTip

  const metered = meterCalls(decoded, limit)
  for (const { call, repeats } of metered.calls) {
    let toolName: ToolName | undefined
    try {
      toolName = toolNameFrom(call.tool)
    } catch {
      toolName = undefined
    }
    const entry = toolName === undefined ? undefined : ctx.entries.get(toolName)

    const reject = (code: string, detail?: JsonValue): void => {
      // A collapsed run states its own size: the model must see that it
      // repeated itself, not silently lose the repeats.
      const withRepeats =
        repeats > 1
          ? {
              ...(isJsonObject(detail) ? detail : detail === undefined ? {} : { detail }),
              repeated: repeats,
              note: "identical consecutive calls in one output collapsed into this one",
            }
          : detail
      const block = messageBlock(
        {
          role: "tool_call",
          tool: toolName ?? "unknown_tool",
          input: call.input,
          targets: null,
          fault: withRepeats === undefined ? { code } : { code, detail: withRepeats },
        },
        ctx.provenance,
        tip,
      )
      blocks.push(block)
      planned.push({ kind: "rejected", block })
      ctx.view.addBlock(block)
      tip = block.id
    }

    if (toolName === undefined || entry === undefined) {
      reject("tool_unknown", {
        observed: call.tool,
        expected: "a tool declared in this context",
        mend: "declare a user tool by binding tools/<name>, or use a listed systool",
      })
      continue
    }

    try {
      if (entry.kind === "sys") {
        if (ctx.by === "surface") {
          reject("tool_not_surface_callable", {
            tool: toolName,
            expected: "a user tool whose binding declares visibility including \"surface\"",
            observed: "a systool",
            mend: "systools are the machine's own gestures and never run from a screen; give the screen a user tool that does this work",
          })
          continue
        }
        const def = ctx.table.get(toolName)
        if (def === undefined) {
          reject("capability_missing", { tool: toolName })
          continue
        }
        const admitted = await def.admit(
          {
            view: ctx.view,
            head: ctx.head,
            capabilities: ctx.capabilities,
            processes: ctx.processes,
            assistant: ctx.assistant,
          },
          call.input,
        )
        const block = messageBlock(
          { role: "tool_call", tool: toolName, input: call.input, targets: admitted.targets as unknown as JsonValue },
          ctx.provenance,
          tip,
        )
        blocks.push(block)
        ctx.view.addBlock(block)
        admitted.predict?.(ctx.view, block.id)
        planned.push({ kind: "sys", block, def, readings: admitted.readings })
        tip = block.id
      } else {
        if (ctx.by === "surface" && !(entry.descriptor.visibility ?? ["model"]).includes("surface")) {
          reject("tool_not_surface_callable", {
            tool: toolName,
            expected: 'a binding whose descriptor carries visibility: ["model", "surface"]',
            observed: entry.descriptor.visibility ?? ["model"],
            mend: "re-bind tools/" + toolName + " with visibility naming surface, or answer this act yourself",
          })
          continue
        }
        const { implementation, route } = await admitUser(ctx, entry)
        const mediaType = artifactTypeOf(entry.descriptor, call.input)
        const block = messageBlock(
          { role: "tool_call", tool: toolName, input: call.input, targets: { implementation } },
          ctx.provenance,
          tip,
        )
        blocks.push(block)
        ctx.view.addBlock(block)
        planned.push({
          kind: "user",
          block,
          route,
          implementation,
          framing: entry.descriptor.stream ?? "lines",
          ...(mediaType !== undefined ? { mediaType } : {}),
          readings: [],
        })
        tip = block.id
      }
    } catch (error) {
      const admissionFault = isFault(error) ? error.fault : asFault(error, "admission_failed")
      reject(admissionFault.code, admissionFault.detail)
    }
  }

  if (metered.dropped > 0) {
    // The overflow is a record, not a silence: one inert block naming how
    // many calls this output lost and the wall it hit.
    const block = messageBlock(
      {
        role: "tool_call",
        tool: "unknown_tool",
        input: null,
        targets: null,
        fault: {
          code: "output_calls_capped",
          detail: {
            limit,
            dropped: metered.dropped,
            expected: `at most ${String(limit)} distinct calls in one output`,
            mend: "emit the calls this turn needs; a repeated call is answered once, and the rest of the work belongs to the next turn",
          },
        },
      },
      ctx.provenance,
      tip,
    )
    blocks.push(block)
    planned.push({ kind: "rejected", block })
    ctx.view.addBlock(block)
    tip = block.id
  }

  return { blocks, planned, tip }
}
