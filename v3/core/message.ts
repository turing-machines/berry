import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import { fault, type Fault } from "./fault.ts"
import { type BlockId, blockIdFromText } from "./codec.ts"
import { type ToolName, toolNameFrom } from "./names.ts"

/**
 * Canonical message payloads (§3). One canonical role per record: `system`,
 * `user`, `assistant`, `tool_call` or `tool_result`. Stored roles are not
 * names copied from one provider API; adapters translate.
 */
export type ContentRole = "system" | "user" | "assistant"

export type MessagePart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "json"; value: JsonValue }>
  | Readonly<{ kind: "block"; block: BlockId }>

export type ContentMessage = Readonly<{
  role: ContentRole
  parts: readonly MessagePart[]
}>

export type ToolTargets = Readonly<{ [field: string]: BlockId }>

export type AdmittedToolCall = Readonly<{
  role: "tool_call"
  tool: ToolName
  input: JsonValue
  targets: ToolTargets
}>

export type RejectedToolCall = Readonly<{
  role: "tool_call"
  tool: ToolName
  input: JsonValue
  targets: null
  fault: Fault
}>

export type ToolCall = AdmittedToolCall | RejectedToolCall

export type ToolStatus = "ok" | "fault" | "cancelled" | "indeterminate"

/**
 * The common success header (§3). The operation-specific extension is
 * validated by Machine against the resolved call contract; Core carries it
 * as opaque extra fields.
 */
export type OkResult = Readonly<{
  role: "tool_result"
  call: BlockId
  status: "ok"
  extension: Readonly<{ [field: string]: JsonValue }>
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

const CONTENT_ROLES: readonly string[] = ["system", "user", "assistant"]
const FAIL_STATUSES: readonly string[] = ["fault", "cancelled", "indeterminate"]

export const decodeMessagePart = (value: JsonValue | undefined, path: string): MessagePart => {
  if (!isJsonObject(value)) {
    throw fault("message_part_invalid", { path, expected: "{ kind: text|json|block, ... }", observed: typeof value })
  }
  const kind = value["kind"]
  if (kind === "text") {
    if (typeof value["text"] !== "string" || Object.keys(value).length !== 2) {
      throw fault("message_part_invalid", { path, expected: '{ kind: "text", text: string }', observed: Object.keys(value).sort() })
    }
    return { kind: "text", text: value["text"] }
  }
  if (kind === "json") {
    if (!("value" in value) || Object.keys(value).length !== 2) {
      throw fault("message_part_invalid", { path, expected: '{ kind: "json", value: JsonValue }', observed: Object.keys(value).sort() })
    }
    return { kind: "json", value: value["value"] as JsonValue }
  }
  if (kind === "block") {
    if (typeof value["block"] !== "string" || Object.keys(value).length !== 2) {
      throw fault("message_part_invalid", { path, expected: '{ kind: "block", block: BlockId }', observed: Object.keys(value).sort() })
    }
    return { kind: "block", block: blockIdFromText(value["block"]) }
  }
  throw fault("message_part_invalid", { path, expected: "kind text | json | block", observed: String(kind) })
}

const decodeParts = (value: JsonValue | undefined, path: string): readonly MessagePart[] => {
  if (!Array.isArray(value)) {
    throw fault("message_parts_invalid", { path, expected: "MessagePart[]", observed: typeof value })
  }
  return value.map((part, i) => decodeMessagePart(part, `${path}[${i}]`))
}

const decodeFault = (value: JsonValue | undefined, path: string): Fault => {
  if (!isJsonObject(value) || typeof value["code"] !== "string") {
    throw fault("fault_invalid", { path, expected: "{ code: string, detail? }", observed: typeof value })
  }
  const keys = Object.keys(value)
  for (const key of keys) {
    if (key !== "code" && key !== "detail") {
      throw fault("fault_invalid", { path, expected: "only code and detail fields", observed: keys.sort() })
    }
  }
  return "detail" in value
    ? { code: value["code"], detail: value["detail"] as JsonValue }
    : { code: value["code"] }
}

const decodeTargets = (value: JsonValue | undefined): ToolTargets => {
  if (!isJsonObject(value)) {
    throw fault("tool_call_targets_invalid", { expected: "object of field -> BlockId, or null with fault", observed: typeof value })
  }
  const targets: { [field: string]: BlockId } = {}
  for (const field of Object.keys(value)) {
    const id = value[field]
    if (typeof id !== "string") {
      throw fault("tool_call_targets_invalid", { field, expected: "BlockId", observed: typeof id })
    }
    targets[field] = blockIdFromText(id)
  }
  return targets
}

/** Header fields of tool_result; everything else is the contract extension. */
const RESULT_HEADER_FIELDS: readonly string[] = ["role", "call", "status", "fault", "parts"]

export const decodeMessage = (payload: JsonValue): Message => {
  if (!isJsonObject(payload)) {
    throw fault("message_invalid", { expected: "object with canonical role", observed: typeof payload })
  }
  const role = payload["role"]
  if (typeof role !== "string") {
    throw fault("message_invalid", { expected: "role: system|user|assistant|tool_call|tool_result", observed: typeof role })
  }

  if (CONTENT_ROLES.includes(role)) {
    const keys = Object.keys(payload).sort()
    if (keys.length !== 2 || keys[0] !== "parts" || keys[1] !== "role") {
      throw fault("message_invalid", { role, expected: "{ role, parts }", observed: keys })
    }
    return { role: role as ContentRole, parts: decodeParts(payload["parts"], "parts") }
  }

  if (role === "tool_call") {
    const keys = Object.keys(payload).sort()
    const tool = payload["tool"]
    if (typeof tool !== "string") {
      throw fault("message_invalid", { role, expected: "tool: ToolName", observed: typeof tool })
    }
    if (!("input" in payload) || !("targets" in payload)) {
      throw fault("message_invalid", { role, expected: "{ role, tool, input, targets, fault? }", observed: keys })
    }
    const input = payload["input"] as JsonValue
    if (payload["targets"] === null) {
      if (keys.join(",") !== "fault,input,role,targets,tool") {
        throw fault("message_invalid", { role, expected: "rejected call: { role, tool, input, targets: null, fault }", observed: keys })
      }
      return {
        role: "tool_call",
        tool: toolNameFrom(tool),
        input,
        targets: null,
        fault: decodeFault(payload["fault"], "fault"),
      }
    }
    if (keys.join(",") !== "input,role,targets,tool") {
      throw fault("message_invalid", { role, expected: "admitted call: { role, tool, input, targets }", observed: keys })
    }
    return { role: "tool_call", tool: toolNameFrom(tool), input, targets: decodeTargets(payload["targets"]) }
  }

  if (role === "tool_result") {
    const call = payload["call"]
    if (typeof call !== "string") {
      throw fault("message_invalid", { role, expected: "call: BlockId of the tool_call", observed: typeof call })
    }
    const status = payload["status"]
    if (status === "ok") {
      if ("fault" in payload) {
        throw fault("message_invalid", { role, expected: "no fault field on ok result", observed: "fault" })
      }
      const extension: { [field: string]: JsonValue } = {}
      for (const key of Object.keys(payload)) {
        if (!RESULT_HEADER_FIELDS.includes(key)) extension[key] = payload[key] as JsonValue
      }
      if ("parts" in payload) extension["parts"] = payload["parts"] as JsonValue
      return { role: "tool_result", call: blockIdFromText(call), status: "ok", extension }
    }
    if (typeof status === "string" && FAIL_STATUSES.includes(status)) {
      for (const key of Object.keys(payload)) {
        if (!RESULT_HEADER_FIELDS.includes(key)) {
          throw fault("message_invalid", { role, expected: "no state postcondition on a non-success result", observed: key })
        }
      }
      const failed: FailedResult = {
        role: "tool_result",
        call: blockIdFromText(call),
        status: status as Exclude<ToolStatus, "ok">,
        fault: decodeFault(payload["fault"], "fault"),
        ...("parts" in payload ? { parts: decodeParts(payload["parts"], "parts") } : {}),
      }
      return failed
    }
    throw fault("message_invalid", { role, expected: "status: ok|fault|cancelled|indeterminate", observed: String(status) })
  }

  throw fault("message_invalid", { expected: "role: system|user|assistant|tool_call|tool_result", observed: role })
}

/** Encode a Message value back to its canonical payload shape. */
export const encodeMessage = (message: Message): JsonValue => {
  switch (message.role) {
    case "system":
    case "user":
    case "assistant":
      return { role: message.role, parts: message.parts as unknown as JsonValue }
    case "tool_call":
      return message.targets === null
        ? {
            role: "tool_call",
            tool: message.tool,
            input: message.input,
            targets: null,
            fault: message.fault as unknown as JsonValue,
          }
        : {
            role: "tool_call",
            tool: message.tool,
            input: message.input,
            targets: message.targets as unknown as JsonValue,
          }
    case "tool_result": {
      if (message.status === "ok") {
        const { extension } = message
        const base: { [key: string]: JsonValue } = { role: "tool_result", call: message.call, status: "ok" }
        for (const key of Object.keys(extension)) {
          const value = extension[key]
          if (value !== undefined) base[key] = value
        }
        return base
      }
      const base: { [key: string]: JsonValue } = {
        role: "tool_result",
        call: message.call,
        status: message.status,
        fault: message.fault as unknown as JsonValue,
      }
      if (message.parts !== undefined) base["parts"] = message.parts as unknown as JsonValue
      return base
    }
  }
}

const partBlocks = (parts: readonly MessagePart[]): BlockId[] =>
  parts.flatMap((part) => (part.kind === "block" ? [part.block] : []))

/**
 * Typed BlockIds exposed by the message codec, in codec order (law 6):
 * content parts in order; admitted call targets in canonical field order;
 * for results, the call first, then extension references in sorted field
 * order, then diagnostic or extension parts blocks in order.
 */
export const messageReferencedBlocks = (message: Message): readonly BlockId[] => {
  switch (message.role) {
    case "system":
    case "user":
    case "assistant":
      return partBlocks(message.parts)
    case "tool_call": {
      if (message.targets === null) return []
      const fields = Object.keys(message.targets).sort()
      return fields.map((field) => message.targets[field]!)
    }
    case "tool_result": {
      const refs: BlockId[] = [message.call]
      if (message.status !== "ok") {
        if (message.parts !== undefined) refs.push(...partBlocks(message.parts))
        return refs
      }
      const ext = message.extension
      for (const field of Object.keys(ext).sort()) {
        const value = ext[field]
        if (field === "parts" && Array.isArray(value)) {
          for (const [i, raw] of value.entries()) refs.push(...partBlocks([decodeMessagePart(raw, `parts[${i}]`)]))
          continue
        }
        if (!isJsonObject(value as JsonValue)) continue
        const record = value as Readonly<{ [key: string]: JsonValue }>
        // Known extension references: ref.block, binding.at.block, enqueued.block.
        if (field === "ref" && typeof record["block"] === "string") {
          refs.push(blockIdFromText(record["block"]))
        }
        if (field === "binding" && isJsonObject(record["at"]) && typeof (record["at"] as { [k: string]: JsonValue })["block"] === "string") {
          refs.push(blockIdFromText((record["at"] as { [k: string]: JsonValue })["block"] as string))
        }
        if (field === "enqueued" && typeof record["block"] === "string") {
          refs.push(blockIdFromText(record["block"]))
        }
      }
      return refs
    }
  }
}
