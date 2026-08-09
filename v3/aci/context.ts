import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { StreamFraming } from "../ports/process-bridge.ts"
import { type Fault, fault } from "../core/fault.ts"
import { type BlobId, type BlockId, type Bytes, blockIdFromText, canonicalJsonText } from "../core/codec.ts"
import type { RefName } from "../core/names.ts"
import { type Block, BLOB_TYPE, MESSAGE_TYPE, isInstallation } from "../core/block.ts"
import { decodeBlobPayload, isMediaType } from "../core/blob.ts"
import {
  type ContentMessage,
  type Message,
  type MessagePart,
  type ToolCall,
  decodeMessage,
} from "../core/message.ts"
import { LLM_CONFIG, PREFIX_NAMESPACE, WINDOW_AFTER, isToolsKey, toolNameOfKey } from "../core/binding.ts"
import { readTree } from "./tree.ts"
import { screenEntryOf, screenTreeLine } from "./written-screen.ts"
import type { BlockAddress } from "../core/address.ts"
import { type ToolName, isSystoolName } from "../core/names.ts"
import type { Binding, BindingView } from "../core/binding-view.ts"
import type { LlmConfig, LlmContext, LlmMessage, LlmPart, LlmToolDeclaration } from "../ports/llm.ts"
import { type SystoolContract, toolDeclaration } from "./contract.ts"
import { renderResult } from "./result-render.ts"

/**
 * The user-tool declaration (§9): only the LLM-facing description and input
 * schema plus the launch-boundary declarations below. ONE reader
 * (`readToolDescriptor`) decodes this shape wherever it is written — a
 * `tools/*` binding value or a seed `schema.json` — so a seeded tool may
 * declare exactly what a bound one may, and the two doors cannot drift.
 */
export type ToolDescriptor = Readonly<{
  description: string
  input: JsonValue
  stream?: StreamFraming
  /** Declared type of the tool's whole-stream artifact (§7): the
   * launch boundary names the bytes, the sink never sniffs them. */
  mediaType?: string
  /** WHO may call this tool (§7). Absent means the model alone — the
   * default no binding has to state. Naming "surface" lets a rendered
   * screen dispatch it without spending a model pass; naming only
   * "surface" keeps it out of the model's declarations entirely. */
  visibility?: readonly ("model" | "surface")[]
  /** The declaration may defer to the call: the named input field of
   * each invocation carries the artifact's media type (§7) — a tool
   * that lands DIFFERENT files declares where its caller says the
   * type, never a fixed one. */
  mediaTypeFrom?: string
}>

export const TOOL_DESCRIPTOR_SHAPE =
  'descriptor with { description: string, input: object, stream?: "lines" | "whole" | "files" | "tree", mediaType?: "type/subtype", mediaTypeFrom?: "<input field>", visibility?: ["model" | "surface", …] }'

/** The one total reader of the descriptor shape; undefined means the value
 * is not a descriptor, and the caller states its own boundary's fault. */
export const readToolDescriptor = (value: JsonValue | null | undefined): ToolDescriptor | undefined => {
  if (!isJsonObject(value)) return undefined
  const stream = value["stream"]
  const mediaType = value["mediaType"]
  const mediaTypeFrom = value["mediaTypeFrom"]
  const declared = value["visibility"]
  const visibility: readonly ("model" | "surface")[] | undefined =
    Array.isArray(declared) && declared.length > 0 && declared.every((who) => who === "model" || who === "surface")
      ? (declared as readonly ("model" | "surface")[])
      : undefined
  const optional = new Set(["stream", "mediaType", "mediaTypeFrom", "visibility"])
  const extras = Object.keys(value).filter((f) => f !== "description" && f !== "input" && !optional.has(f))
  if (
    extras.length > 0 ||
    typeof value["description"] !== "string" ||
    !isJsonObject(value["input"]) ||
    (stream !== undefined && stream !== "lines" && stream !== "whole" && stream !== "files" && stream !== "tree") ||
    (mediaType !== undefined && (typeof mediaType !== "string" || !isMediaType(mediaType))) ||
    (mediaTypeFrom !== undefined && (typeof mediaTypeFrom !== "string" || mediaTypeFrom === "")) ||
    (declared !== undefined && visibility === undefined)
  ) {
    return undefined
  }
  return {
    description: value["description"],
    input: value["input"] as JsonValue,
    ...(stream === "whole" || stream === "lines" || stream === "files" || stream === "tree" ? { stream } : {}),
    ...(typeof mediaType === "string" ? { mediaType } : {}),
    ...(typeof mediaTypeFrom === "string" ? { mediaTypeFrom } : {}),
    ...(visibility !== undefined ? { visibility } : {}),
  }
}

/**
 * A tool call is admitted against one entry from `tools/*` (§9). LLM
 * declaration and call admission derive from this same projected entry.
 */
export type ToolEntry =
  | Readonly<{ kind: "user"; descriptor: ToolDescriptor; at: BlockAddress }>
  | Readonly<{ kind: "sys"; contract: SystoolContract }>

export type ProjectedTools = Readonly<{
  entries: ReadonlyMap<ToolName, ToolEntry>
  declarations: readonly LlmToolDeclaration[]
  notices: readonly Fault[]
}>

/**
 * Tool projection (§9): only two stored shapes are accepted — `value: true`
 * without `at` exposes a granted systool from the table; `descriptor + at`
 * declares a user tool. Every other `tools/*` binding is invalid and omitted
 * with a structured fault included as a deterministic context notice; one
 * malformed optional projection never prevents the rest from composing.
 */
export const projectToolEntries = (
  bindings: BindingView,
  systools: readonly SystoolContract[],
): ProjectedTools => {
  const entries = new Map<ToolName, ToolEntry>()
  const declarations: LlmToolDeclaration[] = []
  const notices: Fault[] = []
  const keys = [...bindings.keys()].filter((k) => isToolsKey(k)).sort()
  for (const key of keys) {
    const binding = bindings.get(key)!
    let name: ToolName
    try {
      name = toolNameOfKey(key)
    } catch {
      notices.push({ code: "tool_projection_invalid", detail: { key, expected: "tools/<ToolName>" } })
      continue
    }
    if (binding.value === true && binding.at === undefined) {
      const contract = systools.find((c) => c.name === name)
      if (contract === undefined) {
        notices.push({
          code: "tool_projection_invalid",
          detail: { key, expected: "a systool granted by composition", observed: name },
        })
        continue
      }
      entries.set(name, { kind: "sys", contract })
      declarations.push(toolDeclaration(contract))
      continue
    }
    if (binding.at !== undefined && isJsonObject(binding.value ?? null)) {
      const descriptor = readToolDescriptor(binding.value)
      if (descriptor === undefined) {
        notices.push({
          code: "tool_projection_invalid",
          detail: {
            key,
            expected: TOOL_DESCRIPTOR_SHAPE,
            observed: Object.keys(binding.value as object).sort(),
          },
        })
        continue
      }
      if (isSystoolName(name)) {
        notices.push({
          code: "tool_projection_invalid",
          detail: { key, expected: "the sys_ namespace is reserved for systools" },
        })
        continue
      }
      entries.set(name, { kind: "user", descriptor, at: binding.at })
      // A tool the model may not call is not declared to it: a listing it
      // cannot use is an invitation to a fault.
      if (descriptor.visibility === undefined || descriptor.visibility.includes("model")) {
        declarations.push({ name, description: descriptor.description, input: descriptor.input })
      }
      continue
    }
    notices.push({
      code: "tool_projection_invalid",
      detail: {
        key,
        expected:
          "either { value: true } exposing a granted systool, or { value: descriptor, at: address } declaring a user tool",
      },
    })
  }
  return { entries, declarations, notices }
}

/**
 * Pure context composition (§6, §12, §13): blocks + selected blob bytes +
 * BindingView -> LlmContext, deterministic for a StepView. Prefix and tool
 * entries order by canonical binding-key byte order; no Map iteration,
 * filesystem order or provider adapter changes the result.
 */
export interface ContextSource {
  getBlock(id: BlockId): Promise<Block | undefined>
  getRefTarget(name: RefName): Promise<BlockId | undefined>
  getBlobBytes(id: BlobId): Promise<Bytes | undefined>
}

export type ComposeInput = Readonly<{
  tip: BlockId
  /** Prepared first-parent input blocks, not yet committed (§12 phase 2). */
  prepared: readonly Block[]
  bindings: BindingView
  /** Capability-filtered systool contracts (§13). */
  systools: readonly SystoolContract[]
  /** Standing statements of the attached surfaces (§7): what renders this
   * machine's output and what it can draw. Runtime facts of the wiring,
   * like the capability set — never portable graph state, and never a
   * substitute for what the record itself says. */
  environment?: readonly string[]
  maxWindowBlocks?: number
}>

export type Composed = Readonly<{
  context: LlmContext
  config: LlmConfig | undefined
  /** The one tool projection of this Step: composition consumed its
   * declarations and notices; admission consumes its entries. */
  tools: ProjectedTools
}>

const DEFAULT_WINDOW_BLOCKS = 1000

const resolveAddress = async (
  source: ContextSource,
  binding: Binding,
): Promise<BlockId | undefined> => {
  if (binding.at === undefined) return undefined
  if ("block" in binding.at) return binding.at.block
  return source.getRefTarget(binding.at.ref)
}

const projectMessageText = (message: ContentMessage): string =>
  message.parts
    .map((part) => {
      switch (part.kind) {
        case "text":
          return part.text
        case "json":
          return canonicalJsonText(part.value)
        case "block":
          return `[block ${part.block}]`
      }
    })
    .join("\n")

const decodeUtf8Strict = (bytes: Bytes): string | undefined => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
}

type WindowEntry = Readonly<{ block: Block; message: Message }>

export class ContextComposer {
  private readonly source: ContextSource

  constructor(source: ContextSource) {
    this.source = source
  }

  /** Blob bytes selected by prepared input, Prefix or a read continuation
   * must exist and match their descriptor; otherwise the composition faults
   * before any provider call (§7). */
  private async materializeBlob(descriptorBlock: Block): Promise<LlmPart> {
    const descriptor = decodeBlobPayload(descriptorBlock.payload)
    const bytes = await this.source.getBlobBytes(descriptor.blob)
    if (bytes === undefined || bytes.byteLength !== descriptor.size) {
      throw fault("selected_blob_unavailable", {
        block: descriptorBlock.id,
        blob: descriptor.blob,
        expected: descriptor.size,
        observed: bytes?.byteLength ?? null,
      })
    }
    return {
      kind: "media",
      block: descriptorBlock.id,
      blob: descriptor.blob,
      mediaType: descriptor.mediaType,
      bytes,
    }
  }

  private async projectBlockPart(id: BlockId, materialize: boolean, depth = 0): Promise<readonly LlmPart[]> {
    const block = await this.source.getBlock(id)
    if (block === undefined) throw fault("trajectory_broken", { missing: id })
    if (block.type === BLOB_TYPE) {
      if (materialize) return [await this.materializeBlob(block)]
      const descriptor = decodeBlobPayload(block.payload)
      return [
        {
          kind: "descriptor",
          block: block.id,
          mediaType: descriptor.mediaType,
          size: descriptor.size,
        },
      ]
    }
    // A FILE TREE projects as the one thing it is, in the vocabulary its
    // author can WRITE BACK. Its raw shape — the index json plus one
    // descriptor line per file — taught the wrong lesson: models copy what
    // they see, and a live one, needing to revise its tree, echoed that
    // exact projection into its message text — the index, the descriptor
    // lines — and nothing settled; the user got no game. The projection
    // now names the manifest, its files, and the revision act.
    if (block.type === MESSAGE_TYPE) {
      const held = readTree(block.payload)
      if (held !== undefined) {
        // The line is a shape the machine READS BACK (written-screen.ts):
        // a model that copies its own window re-performs the act instead
        // of minting prose around a confabulated address.
        const files = [...held.files.entries()].map(([path, target]) => ({ path, block: target }))
        return [{ kind: "text", text: screenTreeLine(block.id, screenEntryOf(held.files), files) }]
      }
    }
    // A referenced CONTENT message projects through its ordered parts, one
    // level deep — so a landed input (and its attachment blobs) reads as
    // content, and materialization reaches the bytes. Protocol roles and
    // deeper references stay structured views: no second tool-protocol
    // sequence ever unfolds (§7).
    if (block.type === MESSAGE_TYPE && depth === 0) {
      try {
        const message = decodeMessage(block.payload)
        if (message.role === "user" || message.role === "assistant" || message.role === "system") {
          return this.projectParts(message.parts, materialize, depth + 1)
        }
      } catch {
        // Undecodable payloads fall through to the structured view.
      }
    }
    return [{ kind: "structured", block: block.id, view: { type: block.type, payload: block.payload } }]
  }

  private async projectParts(parts: readonly MessagePart[], materialize: boolean, depth = 0): Promise<readonly LlmPart[]> {
    const projected: LlmPart[] = []
    for (const part of parts) {
      switch (part.kind) {
        case "text":
          projected.push({ kind: "text", text: part.text })
          break
        case "json":
          projected.push({ kind: "json", value: part.value })
          break
        case "block":
          projected.push(...(await this.projectBlockPart(part.block, materialize, depth)))
          break
      }
    }
    return projected
  }

  private async windowBoundary(
    bindings: BindingView,
  ): Promise<Readonly<{ boundary: BlockId | undefined; machinery: ReadonlySet<string> }>> {
    const applied = bindings.get(WINDOW_AFTER)
    if (applied === undefined) return { boundary: undefined, machinery: new Set() }
    if (applied.at === undefined) {
      throw fault("window_after_invalid", {
        expected: "a BlockAddress on the current first-parent path",
        observed: applied.value ?? null,
      })
    }
    const boundary = await resolveAddress(this.source, applied)
    if (boundary === undefined) {
      throw fault("window_after_invalid", { detail: "boundary address does not resolve" })
    }
    // The pair recording the applied boundary is machinery, not conversation
    // (§6): exclude the result block and its call from Window.
    const machinery = new Set<string>([applied.result])
    const resultBlock = await this.source.getBlock(applied.result)
    if (resultBlock !== undefined && resultBlock.type === MESSAGE_TYPE) {
      try {
        const message = decodeMessage(resultBlock.payload)
        if (message.role === "tool_result") machinery.add(message.call)
      } catch {
        // Malformed machinery block: nothing further to exclude.
      }
    }
    return { boundary, machinery }
  }

  private async walkWindow(
    tip: BlockId,
    boundary: BlockId | undefined,
    machinery: ReadonlySet<string>,
    maxBlocks: number,
  ): Promise<readonly WindowEntry[]> {
    const collectedNewestFirst: WindowEntry[] = []
    const includedCalls = new Set<string>()
    const orphanResults = new Set<string>()
    let cursor: BlockId | undefined = tip
    let sawBoundary = false

    while (cursor !== undefined) {
      if (cursor === boundary) {
        sawBoundary = true
        break
      }
      if (collectedNewestFirst.length >= maxBlocks && orphanResults.size === 0) break
      const block = await this.source.getBlock(cursor)
      if (block === undefined) throw fault("trajectory_broken", { missing: cursor })
      // The window is CONVERSATION. Installation records stand on the
      // trajectory like everything else and are addressable like everything
      // else, but nobody said them: what they put in place is projected
      // from the bindings instead, by address, wherever the window happens
      // to begin. Read by provenance and not by position, this holds for a
      // seed edited years into a life as much as for the first boot.
      if (!machinery.has(block.id) && block.type === MESSAGE_TYPE && !isInstallation(block.provenance)) {
        let message: Message | undefined
        try {
          message = decodeMessage(block.payload)
        } catch {
          message = undefined
        }
        if (message !== undefined) {
          collectedNewestFirst.push({ block, message })
          if (message.role === "tool_call") {
            includedCalls.add(block.id)
            orphanResults.delete(block.id)
          }
          if (message.role === "tool_result" && !includedCalls.has(message.call)) {
            orphanResults.add(message.call)
          }
        }
      }
      cursor = block.parents[0]
    }

    if (boundary !== undefined && !sawBoundary && cursor === undefined) {
      throw fault("window_after_invalid", {
        detail: "boundary block is not on the first-parent path",
        boundary,
      })
    }
    if (sawBoundary && orphanResults.size > 0) {
      // Window never exposes a tool_result without its tool_call (§6).
      throw fault("window_splits_exchange", {
        boundary: boundary ?? null,
        orphanCalls: [...orphanResults],
        mend: "move window/after to a block at or before the earliest open tool_call",
      })
    }
    return collectedNewestFirst.reverse()
  }

  private async projectPrefix(bindings: BindingView, notices: Fault[]): Promise<readonly string[]> {
    const entries: string[] = []
    const keys = [...bindings.keys()].filter((k) => k.startsWith(PREFIX_NAMESPACE)).sort()
    for (const key of keys) {
      const binding = bindings.get(key)!
      if (binding.at === undefined) {
        notices.push({
          code: "prefix_projection_invalid",
          detail: {
            key,
            expected: "an addressed system/user/assistant message or UTF-8 text blob",
            mend: "emit the content as a block, name it with sys_ref, then bind at: { ref }",
          },
        })
        continue
      }
      const target = await resolveAddress(this.source, binding)
      const block = target === undefined ? undefined : await this.source.getBlock(target)
      if (block === undefined) {
        notices.push({ code: "prefix_projection_invalid", detail: { key, expected: "a resolvable address" } })
        continue
      }
      if (block.type === BLOB_TYPE) {
        let text: string | undefined
        try {
          const media = await this.materializeBlob(block)
          text = media.kind === "media" ? decodeUtf8Strict(media.bytes) : undefined
        } catch {
          text = undefined
        }
        if (text === undefined) {
          notices.push({ code: "prefix_projection_invalid", detail: { key, expected: "blob bytes decoding as UTF-8 text" } })
          continue
        }
        entries.push(text)
        continue
      }
      if (block.type === MESSAGE_TYPE) {
        let message: Message | undefined
        try {
          message = decodeMessage(block.payload)
        } catch {
          message = undefined
        }
        if (message !== undefined && (message.role === "system" || message.role === "user" || message.role === "assistant")) {
          entries.push(projectMessageText(message))
          continue
        }
      }
      notices.push({
        code: "prefix_projection_invalid",
        detail: { key, expected: "system/user/assistant message or UTF-8 blob; tool records cannot be Prefix entries" },
      })
    }
    return entries
  }

  private projectConfig(bindings: BindingView, notices: Fault[]): LlmConfig | undefined {
    const binding = bindings.get(LLM_CONFIG)
    if (binding === undefined) return undefined
    if (binding.at !== undefined || binding.value === undefined || !isJsonObject(binding.value)) {
      notices.push({
        code: "llm_config_invalid",
        detail: { expected: "one inline { model: { provider, model }, params? } value and no address" },
      })
      return undefined
    }
    const model = binding.value["model"]
    if (!isJsonObject(model) || typeof model["provider"] !== "string" || typeof model["model"] !== "string") {
      notices.push({ code: "llm_config_invalid", detail: { expected: "model: { provider: string, model: string }" } })
      return undefined
    }
    const params = binding.value["params"]
    return {
      model: { provider: model["provider"], model: model["model"] },
      ...(params !== undefined ? { params } : {}),
    }
  }

  /** The compact nature of a block, for acks that name one: what concept
   * stands at the pin, never its content. */
  private async blockNature(id: string): Promise<JsonValue | undefined> {
    let block
    try {
      block = await this.source.getBlock(blockIdFromText(id))
    } catch {
      return undefined
    }
    if (block === undefined) return undefined
    if (block.type === BLOB_TYPE) {
      const descriptor = decodeBlobPayload(block.payload)
      return { type: "blob", mediaType: descriptor.mediaType, size: descriptor.size }
    }
    if (block.type === MESSAGE_TYPE) {
      try {
        return { type: "message", role: decodeMessage(block.payload).role }
      } catch {
        return { type: block.type }
      }
    }
    if (isJsonObject(block.payload) && typeof block.payload["event"] === "string") {
      return { type: block.type, event: block.payload["event"] }
    }
    return { type: block.type }
  }

  /**
   * A rendered result's `parts` keep pinned BlockIds; projection shows each
   * referenced block as a canonical structured view — a blob as its
   * descriptor, everything else as its type and payload (§7). Nested blob
   * references inside those payloads stay descriptors until read explicitly.
   */
  private async enrichRendered(rendered: JsonValue): Promise<JsonValue> {
    if (!isJsonObject(rendered)) return rendered
    // A sys_ref result names a block; the projection states what got named
    // (§13): an ok over a wiring the caller misread must show the mismatch
    // at the moment of naming, not at the next failed use.
    const ref = rendered["ref"]
    if (isJsonObject(ref) && typeof ref["block"] === "string") {
      const nature = await this.blockNature(ref["block"])
      if (nature !== undefined && isJsonObject(nature)) {
        const label = [nature["role"] ?? nature["type"], nature["event"]].filter((v) => typeof v === "string").join(" ")
        const ack = rendered["ack"]
        return {
          ...rendered,
          ...(typeof ack === "string" && label !== "" ? { ack: `${ack} (${label} block)` } : {}),
          ref: { ...ref, target: nature },
        }
      }
    }
    const parts = rendered["parts"]
    if (!Array.isArray(parts)) return rendered
    const enriched: JsonValue[] = []
    for (const raw of parts) {
      if (!isJsonObject(raw) || raw["kind"] !== "block" || typeof raw["block"] !== "string") {
        enriched.push(raw as JsonValue)
        continue
      }
      let block
      try {
        block = await this.source.getBlock(blockIdFromText(raw["block"]))
      } catch {
        block = undefined
      }
      if (block === undefined) {
        enriched.push(raw as JsonValue)
        continue
      }
      if (block.type === BLOB_TYPE) {
        // Project the descriptor without the byte-store key: the model saw
        // two hashes side by side once and bound the unaddressable one.
        const descriptor = decodeBlobPayload(block.payload)
        enriched.push({ ...raw, view: { type: "blob", mediaType: descriptor.mediaType, size: descriptor.size } })
        continue
      }
      const held = block.type === MESSAGE_TYPE ? readTree(block.payload) : undefined
      if (held !== undefined) {
        // A tree in a rendered result projects as its ONE line, never the
        // raw manifest (§13): models copy what they see, and the line is
        // the shape the machine reads back — pins and revision gesture
        // included.
        const files = [...held.files.entries()].map(([path, target]) => ({ path, block: target }))
        enriched.push({
          ...raw,
          view: { type: "tree", line: screenTreeLine(block.id, screenEntryOf(held.files), files) },
        } as JsonValue)
        continue
      }
      enriched.push({ ...raw, view: { type: block.type, payload: block.payload } } as JsonValue)
    }
    return { ...rendered, parts: enriched }
  }

  async compose(input: ComposeInput): Promise<Composed> {
    const notices: Fault[] = []
    const { boundary, machinery } = await this.windowBoundary(input.bindings)
    const window = await this.walkWindow(
      input.tip,
      boundary,
      machinery,
      input.maxWindowBlocks ?? DEFAULT_WINDOW_BLOCKS,
    )

    const preparedEntries: WindowEntry[] = input.prepared.map((block) => ({
      block,
      message: decodeMessage(block.payload),
    }))
    const all = [...window, ...preparedEntries]

    // Results after the last settled assistant block are the continuation the
    // next pass runs on; their direct sys_read blob targets materialize (§7).
    let lastAssistant = -1
    for (let i = 0; i < all.length; i++) {
      if (all[i]!.message.role === "assistant") lastAssistant = i
    }

    const callsById = new Map<string, ToolCall>()
    for (const entry of all) {
      if (entry.message.role === "tool_call") callsById.set(entry.block.id, entry.message)
    }
    const lookupCall = async (id: BlockId): Promise<ToolCall | undefined> => {
      const inWindow = callsById.get(id)
      if (inWindow !== undefined) return inWindow
      const block = await this.source.getBlock(id)
      if (block === undefined || block.type !== MESSAGE_TYPE) return undefined
      try {
        const message = decodeMessage(block.payload)
        return message.role === "tool_call" ? message : undefined
      } catch {
        return undefined
      }
    }

    const messages: LlmMessage[] = []
    for (let i = 0; i < all.length; i++) {
      const { block, message } = all[i]!
      switch (message.role) {
        case "system":
        case "user":
        case "assistant": {
          messages.push({
            role: message.role,
            parts: await this.projectParts(message.parts, i >= window.length),
          })
          break
        }
        case "tool_call": {
          messages.push({ role: "tool_call", call: block.id, tool: message.tool, input: message.input })
          break
        }
        case "tool_result": {
          const call = await lookupCall(message.call)
          const rendered = await this.enrichRendered(renderResult(call, message))
          let media: readonly LlmPart[] | undefined
          if (
            i > lastAssistant &&
            message.status === "ok" &&
            call !== undefined &&
            call.targets !== null &&
            call.tool === "sys_read" &&
            call.targets["at"] !== undefined
          ) {
            const target = await this.source.getBlock(call.targets["at"])
            if (target !== undefined && target.type === BLOB_TYPE) {
              media = [await this.materializeBlob(target)]
            }
          }
          messages.push({
            role: "tool_result",
            call: message.call,
            tool: call?.tool ?? ("unknown" as never),
            rendered,
            ...(media !== undefined ? { media } : {}),
          })
          break
        }
      }
    }

    // THE TURN'S BRIEF, at the window's tail (§4). The machine states the
    // one fact the model cannot see: what happens after this turn ends.
    // A live eval tape paid for the silence — the model ended a turn with
    // "I will raise the tunnel now" and no act, the Head lawfully slept,
    // and the user waited forever for a link nobody was coming to make.
    // The machine judges no prose and guesses no intent: it says what it
    // will DO, and lets the model answer with an act or with words
    // knowing which one keeps the work alive.
    messages.push({
      role: "system",
      parts: [
        {
          kind: "text",
          text: [
            "TURN.",
            input.prepared.length > 0
              ? "You are answering the input that just landed above."
              : "No new input landed: this turn continues your own work, and the results above are yours to read.",
            "Two endings, and what each MEANS here:",
            "- calls — the machine runs them and brings their results back to you in the next window; the work continues by itself.",
            "- words with no call — this Head SLEEPS until someone speaks to it again.",
            "Sleeping is the RIGHT ending when what comes next is not yours to decide: ask, and the answer wakes this Head. It is the WRONG ending when the next step is yours — nothing you announced will happen on its own.",
            "So an intention is not an act. If the next step is yours, take it in this turn. If it is the other party's, ask for exactly what you need and stop — a call that does nothing is not a way to stay awake, and the turn after it faces the same choice with one pass spent.",
          ].join("\n"),
        },
      ],
    })

    const system = [...(await this.projectPrefix(input.bindings, notices))]
    // What renders this machine's output, stated by the surfaces themselves
    // (§7). It stands after the standing prompt and before the notices: the
    // model reads what its screens can actually draw instead of guessing,
    // and the seed teaches the mechanism only, never the vocabulary.
    if (input.environment !== undefined && input.environment.length > 0) {
      system.push(`SURFACES:\n${input.environment.join("\n\n")}`)
    }
    const config = this.projectConfig(input.bindings, notices)
    const projected = projectToolEntries(input.bindings, input.systools)
    notices.push(...projected.notices)
    const tools = projected.declarations
    if (notices.length > 0) {
      system.push(
        "MACHINE NOTICES:\n" + notices.map((n) => canonicalJsonText(n as unknown as JsonValue)).join("\n"),
      )
    }

    return {
      context: { system, messages, tools },
      config,
      tools: projected,
    }
  }
}
