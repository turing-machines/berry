import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { ToolCall, ToolResult } from "../core/message.ts"
import { SYS_REF, readRefInput } from "../core/ref.ts"
import { SYS_BIND, readBindInput } from "../core/binding.ts"
import { SYS_EXEC, readExecInput } from "../core/process.ts"

/**
 * Derived provider-facing results and faults (§13). A successful systool
 * result contains the exact low-level field defined by its table entry; the
 * short acknowledgement shown to an LLM is derived from that field, never a
 * second stored statement. The ack states the canonical reading of a
 * charitably read input (§13 Priors first), re-derived deterministically
 * from the immutable call. A fault says what was invalid and how to form a
 * valid call.
 */
const deriveReadings = (call: ToolCall | undefined): readonly string[] => {
  if (call === undefined || call.targets === null) return []
  try {
    if (call.tool === SYS_REF) return readRefInput(call.input).readings
    if (call.tool === SYS_BIND) return readBindInput(call.input).readings
    if (call.tool === SYS_EXEC) return readExecInput(call.input).readings
  } catch {
    return []
  }
  return []
}

const deriveAck = (call: ToolCall | undefined, extension: Readonly<{ [k: string]: JsonValue }>): string | undefined => {
  if (call === undefined) return undefined
  const ext = extension
  // Any Computer-backed tool call may outlive its budget and detach (§7):
  // the ack states the leash, or the model believes the work was cut short.
  if (ext["detached"] === true && typeof ext["process"] === "string") {
    return `call budget elapsed; process ${ext["process"]} detached and stays leashed — output continues to land here as process records; stop with sys_stop`
  }
  switch (call.tool) {
    case "sys_ref": {
      const record = ext["ref"]
      if (isJsonObject(record)) {
        const name = String(record["name"])
        return record["block"] === null ? `ref ${name} cleared` : `ref ${name} -> ${String(record["block"])}`
      }
      return undefined
    }
    case "sys_bind": {
      const record = ext["binding"]
      if (isJsonObject(record)) {
        const key = String(record["key"])
        if (record["value"] === null) return `binding ${key} cleared`
        // A declared tool is invoked as a tool: teach the act, or the model
        // reaches for sys_exec to "test the binary" it just bound.
        return key.startsWith("tools/") && record["at"] !== undefined
          ? `binding ${key} set; call the tool by name from your next output`
          : `binding ${key} set`
      }
      return undefined
    }
    case "sys_run":
      return typeof ext["head"] === "string" ? `head ${ext["head"]} created; it steps when input arrives` : undefined
    case "sys_exec": {
      if (typeof ext["process"] !== "string") return undefined
      // The ack states the invisible state: an open stdin means a program
      // reading stdin to end WAITS silently, and output arrives later.
      const oneShot = call.targets !== null && call.targets["stdin"] !== undefined
      return oneShot
        ? `process ${ext["process"]} started detached; stdin written and closed; output lands here as process records`
        : `process ${ext["process"]} started detached; stdin stays open — a program reading stdin to end waits until sys_stdin writes and sys_stop closes; output lands here as process records`
    }
    case "sys_send": {
      const enq = ext["enqueued"]
      if (isJsonObject(enq)) {
        return `enqueued on ${String(enq["head"])}; delivery lands at its next Step`
      }
      return undefined
    }
    case "sys_stdin":
      return typeof ext["written"] === "number" ? `${ext["written"]} bytes written to stdin` : undefined
    case "sys_close":
      return typeof ext["closed"] === "string" ? `head ${ext["closed"]} closed` : undefined
    case "sys_stop":
      return typeof ext["stopped"] === "string" ? `process ${ext["stopped"]} stopped; exit recorded` : undefined
    default:
      return undefined
  }
}

export const renderResult = (call: ToolCall | undefined, result: ToolResult): JsonValue => {
  if (result.status !== "ok") {
    const rendered: { [k: string]: JsonValue } = {
      status: result.status,
      fault: result.fault as unknown as JsonValue,
    }
    if (result.parts !== undefined) rendered["parts"] = result.parts as unknown as JsonValue
    return rendered
  }
  const rendered: { [k: string]: JsonValue } = { status: "ok" }
  for (const field of Object.keys(result.extension)) {
    const value = result.extension[field]
    if (value !== undefined) rendered[field] = value
  }
  const ack = deriveAck(call, result.extension)
  if (ack !== undefined) rendered["ack"] = ack
  const readings = deriveReadings(call)
  if (readings.length > 0) rendered["reading"] = readings as unknown as JsonValue
  return rendered
}
