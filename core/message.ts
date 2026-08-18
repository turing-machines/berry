import type { JsonObject, JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import type { Fault } from "./fault.ts"
import { decodeFault, fault } from "./fault.ts"
import type { BlockId } from "./codec.ts"
import { blockIdFromText } from "./codec.ts"
import type { ToolName } from "./names.ts"
import { toolNameFrom } from "./names.ts"

/**
 * The `message` payload family (§3). `type` selects this codec; `role`
 * exists only inside `message` and selects Model semantics (§3.2). The five
 * roles are stored canon, not one provider's names (§3.3).
 */

/**
 * A MessagePart is inline text, inline JSON, or one pinned block reference
 * (§3.5). It never repeats the target's type, and a stored part can hold
 * neither a key nor an unresolved reference — `block` is a strict
 * digest, so those states are unrepresentable.
 */
export type MessagePart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "json"; value: JsonValue }>
  | Readonly<{ kind: "block"; block: BlockId }>

export type ContentRole = "system" | "user" | "assistant"

export type ContentMessage = Readonly<{
  role: ContentRole
  parts: readonly MessagePart[]
}>

export type ToolTargets = Readonly<{ [field: string]: BlockId }>

/**
 * A decodable but inadmissible call commits with `targets: null` and its
 * exact admission fault, and stays inert forever (§14.6) — the state
 * "inadmissible without a recorded fault" is unrepresentable. The
 * admitted variant's `tool` is a canonical ToolName; the inert variant
 * keeps the observed name verbatim — scrubbed and capped, never
 * interpreted: inertness is what makes an unlawful string lawful in the
 * record. Identical consecutive calls collapse into the first carrying
 * the count (§17 Priors 5) — `repeated` is that count, present only
 * when at least one call collapsed.
 */
export type ToolCall =
  | Readonly<{ role: "tool_call"; tool: ToolName; input: JsonValue; targets: ToolTargets; repeated?: number }>
  | Readonly<{ role: "tool_call"; tool: string; input: JsonValue; targets: null; fault: Fault; repeated?: number }>

const MAX_OBSERVED_TOOL = 128

/** The one scrub of an observed tool name (§14.6): control characters
 * drop, length caps; minting scrubs, decoding validates idempotence. */
export const scrubObservedToolText = (text: string): string =>
  [...text]
    .filter((c) => (c.codePointAt(0) ?? 0) >= 0x20)
    .join("")
    .slice(0, MAX_OBSERVED_TOOL)

export type ToolStatus = "ok" | "fault" | "cancelled" | "indeterminate"

/**
 * The common success header (§14.9). Core validates the header; Machine
 * validates the contract extension, so the decoded view carries the
 * remaining payload fields verbatim in `extension` — the stored record
 * itself holds them beside the header, never a generic envelope.
 */
export type OkResult = Readonly<{
  role: "tool_result"
  call: BlockId
  status: "ok"
  extension: JsonObject
}>

export type FailedResult = Readonly<{
  role: "tool_result"
  call: BlockId
  status: Exclude<ToolStatus, "ok">
  fault: Fault
  parts?: readonly MessagePart[]
}>

export type ToolResult = OkResult | FailedResult

export type Message = ContentMessage | ToolCall | ToolResult

const HEADER_KEYS = new Set(["role", "call", "status"])

export const decodeMessagePart = (value: JsonValue, path: string): MessagePart => {
  if (!isJsonObject(value)) {
    throw fault("message_part_invalid", { path, expected: "{ kind, ... }", observed: typeof value })
  }
  const keys = Object.keys(value).sort()
  const kind = value["kind"]
  if (kind === "text" && keys.length === 2 && keys[0] === "kind" && typeof value["text"] === "string") {
    return { kind: "text", text: value["text"] }
  }
  if (kind === "json" && keys.length === 2 && keys[1] === "value" && value["value"] !== undefined) {
    return { kind: "json", value: value["value"] as JsonValue }
  }
  if (kind === "block" && keys.length === 2 && keys[0] === "block" && typeof value["block"] === "string") {
    return { kind: "block", block: blockIdFromText(value["block"]) }
  }
  throw fault("message_part_invalid", {
    path,
    expected: '{ kind: "text", text } | { kind: "json", value } | { kind: "block", block }',
    observed: keys,
  })
}

const decodeParts = (value: JsonValue | undefined, path: string): readonly MessagePart[] => {
  if (!Array.isArray(value)) {
    throw fault("message_part_invalid", { path, expected: "MessagePart[]", observed: typeof value })
  }
  return value.map((part, i) => decodeMessagePart(part as JsonValue, `${path}[${i}]`))
}

const decodeContent = (payload: JsonObject, role: ContentRole): ContentMessage => {
  const keys = Object.keys(payload).sort()
  if (keys.length !== 2 || keys[0] !== "parts" || keys[1] !== "role") {
    throw fault("message_invalid", { expected: "{ role, parts }", observed: keys })
  }
  return { role, parts: decodeParts(payload["parts"], "$.parts") }
}

const decodeToolCall = (payload: JsonObject): ToolCall => {
  const keys = Object.keys(payload).sort()
  if (!("input" in payload) || payload["input"] === undefined) {
    throw fault("tool_call_invalid", { expected: "input present", observed: keys })
  }
  const input = payload["input"] as JsonValue
  const targets = payload["targets"]
  // §17 Priors 5: the count exists only when at least one call collapsed.
  const repeated = payload["repeated"]
  if (repeated !== undefined && (typeof repeated !== "number" || !Number.isInteger(repeated) || repeated < 2)) {
    throw fault("tool_call_invalid", { expected: "repeated: an integer >= 2, or absent", observed: typeof repeated })
  }
  const counted = repeated === undefined ? {} : { repeated }
  const shape = keys.filter((key) => key !== "repeated").join(",")
  if (targets === null) {
    if (shape !== "fault,input,role,targets,tool") {
      throw fault("tool_call_invalid", { expected: "{ role, tool, input, targets: null, fault, repeated? }", observed: keys })
    }
    const observed = payload["tool"]
    if (typeof observed !== "string" || observed !== scrubObservedToolText(observed)) {
      throw fault("tool_call_invalid", { expected: "an observed tool name, scrubbed and capped", observed: typeof observed })
    }
    return { role: "tool_call", tool: observed, input, targets: null, fault: decodeFault(payload["fault"] as JsonValue), ...counted }
  }
  const tool = toolNameFrom(typeof payload["tool"] === "string" ? payload["tool"] : "")
  if (!isJsonObject(targets) || shape !== "input,role,targets,tool") {
    throw fault("tool_call_invalid", { expected: "{ role, tool, input, targets, repeated? }", observed: keys })
  }
  const pins: { [field: string]: BlockId } = {}
  for (const [field, raw] of Object.entries(targets)) {
    pins[field] = blockIdFromText(typeof raw === "string" ? raw : "")
  }
  return { role: "tool_call", tool, input, targets: pins, ...counted }
}

const decodeToolResult = (payload: JsonObject): ToolResult => {
  const call = blockIdFromText(typeof payload["call"] === "string" ? payload["call"] : "")
  const status = payload["status"]
  if (status === "ok") {
    const extension: { [key: string]: JsonValue } = {}
    for (const [key, raw] of Object.entries(payload)) {
      if (!HEADER_KEYS.has(key)) extension[key] = raw as JsonValue
    }
    if ("fault" in extension) {
      throw fault("tool_result_invalid", { expected: "no fault beside status ok", observed: Object.keys(payload).sort() })
    }
    return { role: "tool_result", call, status: "ok", extension }
  }
  if (status === "fault" || status === "cancelled" || status === "indeterminate") {
    const keys = Object.keys(payload).sort()
    const shape = keys.join(",")
    if (shape !== "call,fault,role,status" && shape !== "call,fault,parts,role,status") {
      throw fault("tool_result_invalid", { expected: "{ role, call, status, fault, parts? }", observed: keys })
    }
    const failure = decodeFault(payload["fault"] as JsonValue)
    if ("parts" in payload) {
      return { role: "tool_result", call, status, fault: failure, parts: decodeParts(payload["parts"], "$.parts") }
    }
    return { role: "tool_result", call, status, fault: failure }
  }
  throw fault("tool_result_invalid", { expected: "status ok|fault|cancelled|indeterminate", observed: String(status) })
}

/** The one strict reader of the stored `message` payload family (§3.2). */
export const decodeMessage = (payload: JsonValue): Message => {
  if (!isJsonObject(payload)) {
    throw fault("message_invalid", { expected: "{ role, ... }", observed: typeof payload })
  }
  const role = payload["role"]
  switch (role) {
    case "system":
    case "user":
    case "assistant":
      return decodeContent(payload, role)
    case "tool_call":
      return decodeToolCall(payload)
    case "tool_result":
      return decodeToolResult(payload)
    default:
      throw fault("message_role_invalid", {
        expected: "system|user|assistant|tool_call|tool_result",
        observed: typeof role === "string" ? role : typeof role,
      })
  }
}

/**
 * §14.9 THE RESULT FIELD VOCABULARY — the exact field names ok results
 * carry beyond the closed header: each systool contract's `success`
 * field and the machine-enriched extras of the computer route. ONE
 * spelling each, imported by writer and reader alike, so a declared
 * name and its consumer can never drift (a reader's free literal once
 * lived in six unrelated files).
 */
export const STORE_FIELD = "store"
export const PARTS_FIELD = "parts"
export const HEAD_FIELD = "head"
export const PROCESS_FIELD = "process"
export const ENQUEUED_FIELD = "enqueued"
export const WRITTEN_FIELD = "written"
export const CLOSED_FIELD = "closed"
export const STOPPED_FIELD = "stopped"
export const SIGNATURE_FIELD = "signature"
export const TREE_FIELD = "tree"
