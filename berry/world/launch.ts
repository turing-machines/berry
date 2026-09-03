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

/** A process-owned HTTP route on the recorded launch, its endpoint bound
 * early or late. `url` declares a fixed loopback endpoint: the machine
 * probes it until it answers and the route stands from the first answer —
 * the supervisor canon's readiness probe, so the program owes no readiness
 * line and a server that prints its address in prose needs no wrapper (a
 * live model spent six cycles hand-writing and debugging that line). `from`
 * is one RFC 6901 JSON Pointer selecting a dynamic endpoint from a complete
 * JSON line on stdout. A selected endpoint is an ephemeral capability held
 * by the live session registry alone; a declared one is the caller's own
 * word and rides the launch as written. Revival applies the same policy to
 * the restarted process. */
export type RouteBinding = Readonly<{ from: string }> | Readonly<{ url: string }>
export type SessionRoute = RouteBinding & Readonly<{ title?: string; raise?: boolean }>

/** THE LOOPBACK LAW of a route endpoint, the one predicate the launch gate
 * and the registry share: absolute http(s) on a loopback name with no
 * userinfo — a process route is a local capability, never a remote address.
 * The normalized endpoint, or nothing. */
export const loopbackEndpoint = (target: string): string | undefined => {
  let parsed: URL
  try {
    parsed = new URL(target)
  } catch {
    return undefined
  }
  const loopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]" || parsed.hostname === "::1"
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !loopback || parsed.username !== "" || parsed.password !== "") return undefined
  return parsed.toString()
}

/** The route's endpoint binding as the record spells it. */
const routeBinding = (route: SessionRoute): Readonly<{ from: string } | { url: string }> => "from" in route ? { from: route.from } : { url: route.url }

/** THE PROGRAM IN THE LINE: a command is one shell line, the market's one
 * form, and an immutable program stands in it by its address under the
 * local mark — `#<digest> --title x`. The record keeps the canonical token
 * and a typed edge to the bytes; the computer materializes the bytes at
 * that word before the shell runs the line. No argument vector exists
 * beside the line (two forms for one launch once had a model naming its
 * script twice, and two readers guessing which copy it meant). */
export type SessionProgram = Readonly<{ address: Address; bytes: Uint8Array }>
export const programToken = (address: Address): string => `#${address.digest}`
const PROGRAM_TOKEN = /#[0-9a-f]{64}(?![0-9a-f])/g

export type SessionLaunch =
  | Readonly<{ kind: "command"; command: string; programs?: readonly SessionProgram[]; cwd?: string; notify?: SessionNotify; pane?: SessionPane; route?: SessionRoute }>
  | Readonly<{ kind: "bash"; command: string; cwd?: string; notify?: SessionNotify; pane?: SessionPane; route?: SessionRoute }>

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
  const route = launch.route === undefined ? {} : { route: { ...routeBinding(launch.route), ...(launch.route.title === undefined ? {} : { title: launch.route.title }), ...(launch.route.raise === undefined ? {} : { raise: launch.route.raise }) } }
  return { kind: launch.kind, command: launch.command, ...(launch.cwd === undefined ? {} : { cwd: launch.cwd }), ...notify, ...pane, ...route }
}

/** The launch as the Computer runs it: the recorded form less the record's
 * own policy, plus the pane drive wire minted into the environment alone. */
export const externalLaunch = (launch: SessionLaunch, wire?: string): ComputerLaunch => {
  const environment = wire === undefined ? {} : { environment: { BERRY_PANE_WIRE: wire } }
  const programs = launch.kind === "command" && launch.programs !== undefined && launch.programs.length > 0
    ? { programs: launch.programs.map((program) => ({ token: programToken(program.address), bytes: program.bytes })) }
    : {}
  return { kind: launch.kind, command: launch.command, ...programs, ...(launch.cwd === undefined ? {} : { cwd: launch.cwd }), ...environment }
}

/** The recorded route binding read back, or nothing when the spelling is not
 * one lawful binding: a pointer that parses, or a loopback endpoint. */
const restoreBinding = (routed: Json | undefined): RouteBinding | undefined => {
  if (!CanonicalCodec.isRecord(routed)) return undefined
  const from = routed["from"]
  const url = routed["url"]
  if (typeof from === "string" && url === undefined) {
    try {
      jsonPointerSegments(from)
      return { from }
    } catch {
      return undefined
    }
  }
  if (typeof url === "string" && from === undefined && loopbackEndpoint(url) !== undefined) return { url }
  return undefined
}

/** The recorded launch read back from a spawn receipt, or nothing when the
 * receipt does not spell one: a program's bytes are the receipt's own typed
 * parents, found by the canonical tokens the line spells, never a host path. */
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
  const binding = restoreBinding(routed)
  if (binding !== undefined && CanonicalCodec.isRecord(routed)) {
    const title = typeof routed["title"] === "string" && routed["title"] !== "" ? routed["title"].slice(0, 64) : undefined
    const raise = typeof routed["raise"] === "boolean" ? routed["raise"] : undefined
    route = { route: { ...binding, ...(title === undefined ? {} : { title }), ...(raise === undefined ? {} : { raise }) } }
  }
  if (value["kind"] === "bash" && typeof value["command"] === "string") {
    return { kind: "bash", command: value["command"], ...(cwd === undefined ? {} : { cwd }), ...notify, ...pane, ...route }
  }
  if (value["kind"] !== "command" || typeof value["command"] !== "string") return undefined
  const command = value["command"]
  const programs: SessionProgram[] = []
  for (const token of new Set([...command.matchAll(PROGRAM_TOKEN)].map((match) => match[0]))) {
    const address = result.parents.find((parent) => programToken(parent) === token)
    const bytes = address === undefined ? undefined : valueBytes(memory, address)
    if (address === undefined || bytes === undefined) return undefined
    programs.push({ address, bytes })
  }
  return { kind: "command", command, ...(programs.length === 0 ? {} : { programs }), ...(cwd === undefined ? {} : { cwd }), ...notify, ...pane, ...route }
}
