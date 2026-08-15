import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import { fault } from "./fault.ts"
import type { BlockId } from "./codec.ts"
import { blockIdFromText } from "./codec.ts"
import type { ProcessId } from "./names.ts"
import { processIdFrom } from "./names.ts"
import type { MessagePart } from "./message.ts"
import { decodeMessagePart } from "./message.ts"

/**
 * The `process` payload family (§3.8): a process record has no message
 * role — Machine wraps one in a `user` message only when it lands on a
 * trajectory (§7.3). `lost` records uncertainty and never proves
 * termination; `suspended` is the terminal a LIVE session receives at
 * machine shutdown — a deliberate pause, not a death — and `revived`
 * names its continuation: the successor ProcessId derives from the
 * revival block's own id, and the record carries the program PIN — a
 * typed BlockId the codec exposes (§4.7), so the pin is a direct
 * parent and a revival's closure carries its program LOCALLY, never
 * only through the anchor chain — plus args, so a chain of revivals
 * stays self-sufficient (§11.13).
 */
/** §12.8: a spawn may ask the machine to PROVISION a client-hosted
 * view for the program — the ONE entrance to the attach road. `offer`
 * NAMES the client offer this view is reserved to (an opaque string a
 * client announced — the ANNOUNCEMENTS region lists each client's
 * attach offers): only a host stating that offer may host, so which
 * client hosts can never depend on scheduling order (a live line's
 * fallback bridge once won the race against the desktop shell and
 * popped an external browser nobody asked for). `label` captions the
 * dock seat (an application's name, never page content — content
 * names itself client-side); the machine mints the relay and hands
 * the program its capabilities through the environment. */
export type SpawnViewAsk = Readonly<{ transport: "attach"; offer: string; label: string; raise: boolean }>

export type ProcessRecord =
  | Readonly<{ process: ProcessId; event: "stdout" | "stderr"; part: MessagePart; path?: string }>
  | Readonly<{ process: ProcessId; event: "exit"; code: number | null; signal: string | null }>
  | Readonly<{ process: ProcessId; event: "lost" }>
  | Readonly<{ process: ProcessId; event: "suspended" }>
  | Readonly<{ process: ProcessId; event: "revived"; program: BlockId; args: readonly string[]; view?: SpawnViewAsk }>

/** The charitable reader of a spawn view ask — the ONE shape, shared
 * by the sys_spawn handler and the revival chain; junk answers
 * undefined and each seam states its own refusal. */
export const decodeSpawnViewAsk = (value: JsonValue | undefined): SpawnViewAsk | undefined => {
  if (!isJsonObject(value) || value["transport"] !== "attach") return undefined
  // The offer is REQUIRED: a reservation-less attach view is the race
  // the tenancy law exists to kill; the admission fault teaches
  // reading the ANNOUNCEMENTS region for the standing offers.
  const offer = typeof value["offer"] === "string" ? value["offer"].trim().slice(0, 64) : ""
  if (offer === "") return undefined
  const label = typeof value["label"] === "string" && value["label"].trim() !== "" ? value["label"].trim().slice(0, 60) : "App"
  // The charitable boolean: models routinely emit "true"/"false" as
  // strings (a live spawn carried raise: "true"), and a string
  // "false" must not read as raised — absent alone defaults true.
  return { transport: "attach", offer, label, raise: value["raise"] !== false && value["raise"] !== "false" }
}

export const decodeProcessRecord = (payload: JsonValue): ProcessRecord => {
  if (!isJsonObject(payload)) {
    throw fault("process_record_invalid", { expected: "{ process, event, ... }", observed: typeof payload })
  }
  const keys = Object.keys(payload).sort()
  const process = processIdFrom(typeof payload["process"] === "string" ? payload["process"] : "")
  const event = payload["event"]
  if ((event === "stdout" || event === "stderr") && keys.join(",") === "event,part,process") {
    return { process, event, part: decodeMessagePart(payload["part"] as JsonValue, "$.part") }
  }
  if ((event === "stdout" || event === "stderr") && keys.join(",") === "event,part,path,process") {
    // §11.7: a file unit names its own path beside the delivered part.
    const path = payload["path"]
    if (typeof path === "string" && path.length > 0) {
      return { process, event, part: decodeMessagePart(payload["part"] as JsonValue, "$.part"), path }
    }
  }
  if (event === "exit" && keys.join(",") === "code,event,process,signal") {
    const code = payload["code"]
    const signal = payload["signal"]
    if ((code === null || (typeof code === "number" && Number.isSafeInteger(code))) && (signal === null || typeof signal === "string")) {
      return { process, event: "exit", code, signal }
    }
  }
  if (event === "lost" && keys.join(",") === "event,process") {
    return { process, event: "lost" }
  }
  if (event === "suspended" && keys.join(",") === "event,process") {
    return { process, event: "suspended" }
  }
  if (event === "revived" && (keys.join(",") === "args,event,process,program" || keys.join(",") === "args,event,process,program,view")) {
    const args = payload["args"]
    if (Array.isArray(args) && args.every((a) => typeof a === "string")) {
      // §4.7: the program is a typed pin — the codec exposes it, so
      // admission requires it among the parents and a revival's closure
      // carries its program locally.
      const program = blockIdFromText(typeof payload["program"] === "string" ? payload["program"] : "")
      const view = decodeSpawnViewAsk(payload["view"])
      if (payload["view"] !== undefined && view === undefined) {
        throw fault("process_record_invalid", { expected: 'view: { transport: "attach", offer, label, raise }', observed: keys })
      }
      return { process, event: "revived", program, args: args as readonly string[], ...(view === undefined ? {} : { view }) }
    }
  }
  throw fault("process_record_invalid", {
    expected: "stdout/stderr + part | exit + code + signal | lost | suspended | revived + program + args",
    observed: keys,
  })
}
