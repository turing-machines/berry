import type { Address } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Memory } from "../memory/memory.ts"
import type { ComputerLaunch } from "./computer.ts"
import { valueBytes } from "./files.ts"

/** THE RECORDED LAUNCH: what a session's spawn says about itself, spelled
 * once into the record and read back at power-on. The spelling and its
 * reading are inverses here, so a launch field added to one is added to
 * the other in the same place; the external form is the Computer's own. */

/** The session's observation policy, chosen by the spawn's caller — the owner
 * of the process's meaning. `every` admits and wakes on every event (the
 * bounded default). `terminal` omits unselected stream noise from the causal
 * record and wakes on process end — and admits one answer after the machine's
 * own stdin write. `never` likewise omits stream noise and records terminal
 * state without waking. Omitted is not dropped: THE HOLD keeps unselected
 * stream output, bounded, and every selecting act on the session — an
 * awaited stdin (the empty-text pull first of all), the answer owed after
 * the machine's own write, the terminal — carries what stood as its prefix.
 * Explicit waits always carry what they select, and a live-route
 * declaration remains a control fact rather than being discarded as stream
 * noise. The policy rides the RECORDED launch, so revival restores it. */
export type SessionNotify = "every" | "terminal" | "never"

/** A pane ask on the recorded launch: this process presents as a real
 * browser pane on the glass, and the machine mints the drive capability
 * into its environment. Riding the launch, revival re-provisions it. */
export type SessionPane = Readonly<{ title: string }>

/** A process-owned HTTP route. `from` is one RFC 6901 JSON Pointer into a
 * complete JSON line on stdout. The recorded launch carries only this
 * selector and optional presentation metadata; the selected loopback URL is
 * an ephemeral capability held by the live session registry. Revival applies
 * the same selector to the restarted process's new output. */
export type SessionRoute = Readonly<{ from: string; title?: string; raise?: boolean }>

export type SessionLaunch =
  | Readonly<{ kind: "command"; command: string; cwd?: string; notify?: SessionNotify; pane?: SessionPane; route?: SessionRoute }>
  | Readonly<{ kind: "bash"; command: string; cwd?: string; notify?: SessionNotify; pane?: SessionPane; route?: SessionRoute }>
  | Readonly<{ kind: "program"; program: Address; bytes: Uint8Array; args: readonly string[]; cwd?: string; notify?: SessionNotify; pane?: SessionPane; route?: SessionRoute }>

/** RFC 6901 is the standing selector for structured process output. Keeping
 * the spelling standard avoids inventing an application-specific readiness
 * grammar. */
export const jsonPointerSegments = (pointer: string): readonly string[] => {
  if (pointer === "") return []
  if (!pointer.startsWith("/")) throw new Error("route.from must be an RFC 6901 JSON Pointer")
  return pointer.slice(1).split("/").map((segment) => {
    if (/~(?:[^01]|$)/.test(segment)) throw new Error("route.from contains an invalid JSON Pointer escape")
    return segment.replaceAll("~1", "/").replaceAll("~0", "~")
  })
}

/** The launch as the record keeps it. */
export const describeLaunch = (launch: SessionLaunch): Json => {
  const notify = launch.notify === undefined ? {} : { notify: launch.notify }
  const pane = launch.pane === undefined ? {} : { pane: { title: launch.pane.title } }
  const route = launch.route === undefined ? {} : { route: { from: launch.route.from, ...(launch.route.title === undefined ? {} : { title: launch.route.title }), ...(launch.route.raise === undefined ? {} : { raise: launch.route.raise }) } }
  if (launch.kind === "command" || launch.kind === "bash") {
    return { kind: launch.kind, command: launch.command, ...(launch.cwd === undefined ? {} : { cwd: launch.cwd }), ...notify, ...pane, ...route }
  }
  return { kind: "program", program: launch.program.value, args: [...launch.args], ...(launch.cwd === undefined ? {} : { cwd: launch.cwd }), ...notify, ...pane, ...route }
}

/** The launch as the Computer runs it: the recorded form less the record's
 * own policy, plus the pane drive wire minted into the environment alone. */
export const externalLaunch = (launch: SessionLaunch, wire?: string): ComputerLaunch => {
  const environment = wire === undefined ? {} : { environment: { BERRY_PANE_WIRE: wire } }
  if (launch.kind === "program") {
    return { kind: "program", bytes: launch.bytes, args: launch.args, ...(launch.cwd === undefined ? {} : { cwd: launch.cwd }), ...environment }
  }
  return { kind: launch.kind, command: launch.command, ...(launch.cwd === undefined ? {} : { cwd: launch.cwd }), ...environment }
}

/** The recorded launch read back from a spawn receipt, or nothing when the
 * receipt does not spell one: a program's bytes are the receipt's own typed
 * parent, never a host path. */
export const restoreLaunch = (memory: Memory, value: Json | undefined, result: Block): SessionLaunch | undefined => {
  if (!CanonicalCodec.isRecord(value) || typeof value["kind"] !== "string") return undefined
  const cwd = typeof value["cwd"] === "string" ? value["cwd"] : undefined
  const spoken = value["notify"]
  const notify: { notify?: SessionNotify } = spoken === "every" || spoken === "terminal" || spoken === "never" ? { notify: spoken } : {}
  // The recorded pane ask revives with the launch; provision then
  // mints a FRESH capability — the reservation is never weakened.
  const asked = value["pane"]
  const pane: { pane?: SessionPane } = CanonicalCodec.isRecord(asked) && typeof asked["title"] === "string" ? { pane: { title: asked["title"] } } : {}
  const routed = value["route"]
  let route: { route?: SessionRoute } = {}
  if (CanonicalCodec.isRecord(routed) && typeof routed["from"] === "string") {
    try {
      jsonPointerSegments(routed["from"])
      const title = typeof routed["title"] === "string" && routed["title"] !== "" ? routed["title"].slice(0, 64) : undefined
      const raise = typeof routed["raise"] === "boolean" ? routed["raise"] : undefined
      route = { route: { from: routed["from"], ...(title === undefined ? {} : { title }), ...(raise === undefined ? {} : { raise }) } }
    } catch {
      route = {}
    }
  }
  if (value["kind"] === "command" && typeof value["command"] === "string") {
    return { kind: "command", command: value["command"], ...(cwd === undefined ? {} : { cwd }), ...notify, ...pane, ...route }
  }
  if (value["kind"] === "bash" && typeof value["command"] === "string") {
    return { kind: "bash", command: value["command"], ...(cwd === undefined ? {} : { cwd }), ...notify, ...pane, ...route }
  }
  if (value["kind"] !== "program" || typeof value["program"] !== "string" || !Array.isArray(value["args"]) || !value["args"].every((held) => typeof held === "string")) return undefined
  const program = result.parents.find((parent) => parent.value === value["program"])
  if (program === undefined) return undefined
  const bytes = valueBytes(memory, program)
  return bytes === undefined ? undefined : { kind: "program", program, bytes, args: value["args"] as readonly string[], ...(cwd === undefined ? {} : { cwd }), ...notify, ...pane, ...route }
}
