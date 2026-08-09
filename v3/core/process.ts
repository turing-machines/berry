import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import { fault } from "./fault.ts"
import { type BlockId, type Opaque, blockIdFromText } from "./codec.ts"
import { type HeadName, type ToolName, headNameFrom, toolNameFrom } from "./names.ts"
import { type MessagePart, decodeMessagePart } from "./message.ts"
import { type Read, unfoldAddressFields } from "./address.ts"

/**
 * ProcessId (§7): a domain-tagged canonical encoding of the launching
 * HeadName and `tool_call` BlockId. The codec validates and recovers both
 * without a store scan. It is an opaque runtime handle — never a
 * BlockAddress, authority token or portable process identity.
 */
export type ProcessId = Opaque<string, "ProcessId">

const PROCESS_ID_VERSION = "v1"
const PROCESS_ID_SHAPE = "process:v1:<HeadName>:<64 hex of the launching tool_call digest>"
const PROCESS_ID = /^process:v1:([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*):([0-9a-f]{64})$/

export const encodeProcessId = (head: HeadName, call: BlockId): ProcessId => {
  const hex = call.slice("sha256:".length)
  return `process:${PROCESS_ID_VERSION}:${head}:${hex}` as ProcessId
}

export const decodeProcessId = (text: string): Readonly<{ head: HeadName; call: BlockId }> => {
  const match = typeof text === "string" ? PROCESS_ID.exec(text) : null
  if (!match) {
    throw fault("process_id_invalid", {
      expected: PROCESS_ID_SHAPE,
      observed: typeof text === "string" ? text.slice(0, 120) : typeof text,
    })
  }
  return { head: headNameFrom(match[1]!), call: blockIdFromText(`sha256:${match[2]!}`) }
}

export const processIdFromText = (text: string): ProcessId => {
  decodeProcessId(text)
  return text as ProcessId
}

export const SYS_EXEC: ToolName = toolNameFrom("sys_exec")

/** sys_exec fields that stand beside `at` (§10). One list feeds both the
 * systool reader and the ack's re-derivation of readings. */
export const EXEC_FIELDS = ["args", "stdin", "stream", "mediaType"] as const

/**
 * Charitable sys_exec input reading (§13 Priors first): fields folded into
 * the `at` object unfold to their canonical place beside it. Never faults;
 * validation of the unfolded fields stays with the systool.
 */
export const readExecInput = (input: JsonValue): Read<Readonly<{ [k: string]: JsonValue }>> => {
  if (!isJsonObject(input)) return { value: {}, readings: [] }
  return unfoldAddressFields(input, "at", EXEC_FIELDS)
}

/** Process block payloads (§3): stdout/stderr, exit, lost. Records have no
 * message role; Machine wraps one in a `user` message only on Head entry. */
export type ProcessRecord =
  | Readonly<{ process: ProcessId; event: "stdout" | "stderr"; part: MessagePart }>
  | Readonly<{ process: ProcessId; event: "exit"; code: number | null; signal: string | null }>
  | Readonly<{ process: ProcessId; event: "lost" }>

export const decodeProcessPayload = (payload: JsonValue): ProcessRecord => {
  if (!isJsonObject(payload)) {
    throw fault("process_payload_invalid", { expected: "{ process, event, ... }", observed: typeof payload })
  }
  const process = payload["process"]
  if (typeof process !== "string") {
    throw fault("process_payload_invalid", { field: "process", expected: PROCESS_ID_SHAPE, observed: typeof process })
  }
  const id = processIdFromText(process)
  const event = payload["event"]
  const keys = Object.keys(payload).sort()
  if (event === "stdout" || event === "stderr") {
    if (keys.join(",") !== "event,part,process") {
      throw fault("process_payload_invalid", { expected: "{ process, event, part }", observed: keys })
    }
    return { process: id, event, part: decodeMessagePart(payload["part"], "part") }
  }
  if (event === "exit") {
    if (keys.join(",") !== "code,event,process,signal") {
      throw fault("process_payload_invalid", { expected: "{ process, event, code, signal }", observed: keys })
    }
    const code = payload["code"]
    const signal = payload["signal"]
    if (code !== null && (typeof code !== "number" || !Number.isSafeInteger(code))) {
      throw fault("process_payload_invalid", { field: "code", expected: "integer | null", observed: String(code) })
    }
    if (signal !== null && typeof signal !== "string") {
      throw fault("process_payload_invalid", { field: "signal", expected: "string | null", observed: typeof signal })
    }
    return { process: id, event: "exit", code: code as number | null, signal: signal as string | null }
  }
  if (event === "lost") {
    if (keys.join(",") !== "event,process") {
      throw fault("process_payload_invalid", { expected: "{ process, event }", observed: keys })
    }
    return { process: id, event: "lost" }
  }
  throw fault("process_payload_invalid", { field: "event", expected: "stdout | stderr | exit | lost", observed: String(event) })
}

/** Block references a process record carries (§7): a stdout/stderr record's
 * one part may name a blob (byte artifacts, oversized text). Charitable and
 * total — an undecodable payload references nothing. */
export const processReferencedBlocks = (payload: JsonValue): readonly BlockId[] => {
  try {
    const record = decodeProcessPayload(payload)
    if ((record.event === "stdout" || record.event === "stderr") && record.part.kind === "block") {
      return [record.part.block]
    }
  } catch {
    // Not a process record — nothing to reference.
  }
  return []
}

export const encodeProcessPayload = (record: ProcessRecord): JsonValue => {
  switch (record.event) {
    case "stdout":
    case "stderr":
      return { process: record.process, event: record.event, part: record.part as unknown as JsonValue }
    case "exit":
      return { process: record.process, event: "exit", code: record.code, signal: record.signal }
    case "lost":
      return { process: record.process, event: "lost" }
  }
}
