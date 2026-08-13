import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { fault } from "../core/fault.ts"
import type { BlobId, BlockId } from "../core/codec.ts"
import type { Block } from "../core/block.ts"
import { BLOB_TYPE, MESSAGE_TYPE } from "../core/block.ts"
import { decodeBlobRecord } from "../core/blob.ts"
import { decodeMessage } from "../core/message.ts"
import type { MessagePart } from "../core/message.ts"
import type { StoreView } from "../core/store.ts"
import { classifyKey, inCanonicalKeyOrder, PREFIX_ENTRY_KEY } from "../core/store.ts"
import type { ProjectedTool } from "../core/contracts.ts"
import { projectParts } from "./result-render.ts"
import type { ModelContext, ToolDeclaration, WindowMessage } from "../ports/model.ts"
import type { ClockReading } from "../ports/clock.ts"
import type { MeterReading } from "../ports/meter.ts"
import type { WindowFill } from "../core/window.ts"

/**
 * The identity prefix stays minimal (§17.8): what the machine is, and the
 * one behavioural law of an ending — operational guidance lives in
 * `prefix/*` content, exact schemas come only from the filtered table.
 */
export const IDENTITY =
  "You operate one head of a record machine: every settled block is immutable, " +
  "and your tool calls are the structural control channel. Content travels in a " +
  "call's value parameter — literal text or JSON, a sha256:… block id, or a " +
  "standing key; links never copy — and can become tools, standing context, " +
  "programs or new heads."

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const

const two = (n: number): string => String(n).padStart(2, "0")

/** §10.14: the clock's civil rendering — pure over the reading (UTC
 * getters on the shifted instant, never the host timezone), so a
 * witness pins the exact line on any machine. */
export const civilClock = (at: ClockReading): string => {
  const shifted = new Date(at.epochMs + at.offsetMinutes * 60_000)
  const sign = at.offsetMinutes < 0 ? "-" : "+"
  const abs = Math.abs(at.offsetMinutes)
  const date = `${WEEKDAYS[shifted.getUTCDay()]} ${shifted.getUTCFullYear()}-${two(shifted.getUTCMonth() + 1)}-${two(shifted.getUTCDate())}`
  const time = `${two(shifted.getUTCHours())}:${two(shifted.getUTCMinutes())}`
  return `${date} ${time} UTC${sign}${two(Math.trunc(abs / 60))}:${two(abs % 60)}`
}

/** §10.14: the gauges the brief may state — each transient, each an
 * invisible-state law made visible: the clock (the machine's one time
 * sense), the meter's spend (§10.20 — a budget enforced without a
 * gauge is a trap), and the window's fill (§9.5 — the size boundary
 * cuts silently, so proactive compaction is blind without it). An
 * unwired gauge states nothing. */
export type BriefGauges = Readonly<{
  clock?: ClockReading | undefined
  meter?: MeterReading | undefined
  window?: WindowFill | undefined
  /** §10.9: the bench root is invisible state — a live model composed
   * an absolute wrapper path from a GUESSED workspace root and burned
   * three passes hunting the real one; the brief states it, so no path
   * is ever guessed. */
  bench?: string | undefined
}>

/** §10.14: the turn brief closes every window — the gauges, which
 * question this pass answers, and what each ending performs. Nothing
 * of it settles: a moment worth remembering is content the model
 * writes itself. */
export const composeBrief = (question: "input" | "results", gauges: BriefGauges = {}): string => {
  const clock = gauges.clock === undefined ? "" : `The clock reads ${civilClock(gauges.clock)}. `
  const meter = gauges.meter
  const spend =
    meter === undefined
      ? ""
      : meter.budget === null
        ? `Metered spend: ${meter.spent} ${meter.unit}. `
        : `Metered spend: ${meter.spent} of ${meter.budget} ${meter.unit} budgeted. `
  const window = gauges.window
  const fill =
    window === undefined
      ? ""
      : `Window: ${window.size} of ${window.max} ${window.unit} (${Math.round((window.size / window.max) * 100)}%). `
  const bench = gauges.bench === undefined ? "" : `Bench root: ${gauges.bench} (file-tool paths are relative to it; bash starts there). `
  const answering =
    question === "input"
      ? "This pass answers the input that just landed above."
      : "This pass reads the results of your own calls returning above."
  return (
    clock +
    spend +
    fill +
    bench +
    answering +
    " Calls keep the work alive; words without a call put this head to sleep, " +
    "so an announced intention performs nothing."
  )
}

/** §9.2's refusal code, minted once beside its owner — the write door
 * (machine/admission.ts) refuses the same class with the same word. */
export const PREFIX_ENTRY_INVALID = "prefix_entry_invalid"

export type PrefixSources = Readonly<{
  block: (id: BlockId) => Block | undefined
  /** Machine loads selected bytes before composition (§10.4); a missing
   * or mismatched blob faults before any provider call. */
  blobText: (id: BlobId) => string | undefined
  /** §10.5: the pricing pass skipped this entry as over-window — it is
   * omitted and the pricer's notice states it; absent skips nothing. */
  skipped?: (key: string) => boolean
}>

/**
 * Prefix projection (§9.2): accepts addressed `system`, `user` or
 * `assistant` messages — ordered parts as system entries — and a blob
 * whose bytes decode as UTF-8 text as one system entry; any other blob
 * faults; `tool_call` and `tool_result` never project. Every entry is a
 * block (§8.1) — a literal stored inline was minted at the door and
 * projects as the content it holds. The projection is a consequence of
 * the entry, never a rewrite of the source block. Order is canonical
 * key byte order (§9.3).
 */
export const projectPrefix = (view: StoreView, sources: PrefixSources): readonly MessagePart[] => {
  const entries: MessagePart[] = []
  // §9.3/§10.9: canonical key order, with the head's OWN entry standing
  // LAST — closest to the conversation. The entry is the head's standing
  // prompt (§13.3); alphabetical order buried a spawned head's persona
  // under fifteen thousand characters of inherited machine law on a
  // live trajectory, and the head answered as the manual instead of as
  // itself. Order within each group stays canonical byte order.
  const ordered = [...inCanonicalKeyOrder(view)].sort(
    (a, b) => Number(a.key === PREFIX_ENTRY_KEY) - Number(b.key === PREFIX_ENTRY_KEY),
  )
  for (const entry of ordered) {
    if (classifyKey(entry.key).kind !== "prefix") continue
    // §10.5: an over-window standing entry was SKIPPED by the pricing
    // pass and its notice states it — a size condition with a lawful
    // degrade, never a §9.2 structural fault.
    if (sources.skipped?.(entry.key as string) === true) continue
    const block = sources.block(entry.block)
    if (block === undefined) throw fault("block_unknown", { block: entry.block })
    if (block.type === MESSAGE_TYPE) {
      const message = decodeMessage(block.payload)
      if (message.role === "tool_call" || message.role === "tool_result") {
        throw fault(PREFIX_ENTRY_INVALID, { key: entry.key, observed: message.role, expected: "system|user|assistant" })
      }
      // §10.2: stored parts carry pins only — a block part projects as
      // its canonical structured view, never a bare bracketed id on the
      // wire.
      entries.push(...projectParts(sources.block, message.parts))
      continue
    }
    if (block.type === BLOB_TYPE) {
      const record = decodeBlobRecord(block.payload)
      const text = sources.blobText(record.blob)
      if (text === undefined) {
        throw fault("prefix_blob_not_text", { key: entry.key, blob: record.blob, mediaType: record.mediaType })
      }
      entries.push({ kind: "text", text })
      continue
    }
    throw fault(PREFIX_ENTRY_INVALID, { key: entry.key, observed: block.type, expected: "message or blob" })
  }
  return entries
}

/** §10.9: one line of the STORE region — a free key and its nature. */
export type StoreListing = Readonly<{ key: string; nature: JsonValue }>

/** §10.9: one line of the SPAWNED region — a live spawned head and the
 * lifecycle its standing note declares. */
export type SpawnedHead = Readonly<{ head: string; daemon: boolean }>

/** A surface's own statement of what it is and can render (§10.8) —
 * scrubbed and capped by Machine, asserted on nobody's behalf. */
export type SurfaceStatement = Readonly<{ surface: string; statement: string }>

const renderTool = (projected: ProjectedTool): ToolDeclaration => {
  if (projected.entry.kind === "sys") {
    const { name, description, input } = projected.entry.contract
    return { name, description, input }
  }
  const descriptor = projected.entry.descriptor
  const description =
    isJsonObject(descriptor) && typeof descriptor["description"] === "string" ? descriptor["description"] : ""
  const input = isJsonObject(descriptor) && descriptor["input"] !== undefined ? (descriptor["input"] as JsonValue) : {}
  return { name: projected.tool, description, input }
}

export type ContextInputs = Readonly<{
  prefix: readonly MessagePart[]
  /** §10.9: the STORE region — every standing free key with its nature,
   * canonical order. The head's own memory index is invisible state and
   * invisible state must be stated where the model looks: without it a
   * model burns calls re-discovering what it already holds. */
  store?: readonly StoreListing[]
  /** §10.9: the PROCESSES region — the head's own LIVE processes, the
   * same invisible-state law as STORE: a live model spawned a second
   * server onto its first one's port and mended EADDRINUSE with a bash
   * kill -9, because nothing showed it its own server was still alive —
   * sys_stop stood one gesture away. Each entry states the program's
   * FACE beside the id: two ids differing only in a hash tail read as
   * one to a model — a live line spawned the same daemon twice,
   * concluded "processes dedup" off the ids alone, and left an orphan
   * running; two same-face lines say "two instances" by themselves. */
  processes?: readonly Readonly<{ process: string; face: string }>[]
  /** §10.9: the SPAWNED region — the head's own LIVE spawned heads, the
   * same invisible-state law: a live spawner hand-kept a store ledger
   * of the four research lines it had launched, bookkeeping the record
   * already held. Derived at composition (§8.4), never stored: the
   * note IS the link (§6.7), so a cleared note unlinks and a closed
   * head leaves the region by construction. */
  spawned?: readonly SpawnedHead[]
  surfaces: readonly SurfaceStatement[]
  window: readonly WindowMessage[]
  brief: string
  tools: readonly ProjectedTool[]
  carry: JsonValue | null
  /** Deterministic context notices (§14.5): malformed optional
   * projections named without blocking the rest. */
  notices?: readonly Fault[]
}>

/**
 * One composed message order (§10.9): the identity prefix, then Prefix
 * entries in canonical key order, then the STORE, PROCESSES, SPAWNED,
 * SURFACES and NOTICES regions (each absent when empty), then Window
 * messages oldest to newest ending with the prepared deliveries, then the
 * turn brief. Nothing else enters the composed messages; tools ride
 * beside them as the filtered table.
 */
export const composeContext = (inputs: ContextInputs): ModelContext => {
  const system: MessagePart[] = [{ kind: "text", text: IDENTITY }, ...inputs.prefix]
  if (inputs.store !== undefined && inputs.store.length > 0) {
    const region = inputs.store.map((e) => `${e.key} — ${JSON.stringify(e.nature)}`).join("\n")
    system.push({ kind: "text", text: `STORE\n${region}` })
  }
  if (inputs.processes !== undefined && inputs.processes.length > 0) {
    // §10.9: repeats say themselves in words — a live line spawned three
    // bridges, stopped two, and the twins stood adjacent with identical
    // faces, unread; a face count is legible where a hash tail is not.
    const counts = new Map<string, number>()
    for (const p of inputs.processes) counts.set(p.face, (counts.get(p.face) ?? 0) + 1)
    const region = inputs.processes
      .map((p) => {
        const twins = p.face === "" ? 1 : (counts.get(p.face) ?? 1)
        return `${p.process} — LIVE${p.face === "" ? "" : ` — ${p.face}`}${twins > 1 ? ` (one of ${twins} LIVE of this same program)` : ""}`
      })
      .join("\n")
    system.push({ kind: "text", text: `PROCESSES\n${region}\nsys_stdin feeds one, sys_stop ends one; a port a LIVE server holds stays held until you stop it.` })
  }
  if (inputs.spawned !== undefined && inputs.spawned.length > 0) {
    const region = inputs.spawned.map((s) => `${s.head} — LIVE${s.daemon ? " (daemon)" : ""}`).join("\n")
    system.push({ kind: "text", text: `SPAWNED\n${region}\nsys_send feeds one, sys_close ends one; a closing head delivers its last word here on its own.` })
  }
  if (inputs.surfaces.length > 0) {
    const region = inputs.surfaces.map((s) => `${s.surface}: ${s.statement}`).join("\n")
    system.push({ kind: "text", text: `SURFACES\n${region}` })
  }
  if (inputs.notices !== undefined && inputs.notices.length > 0) {
    const region = inputs.notices.map((n) => `${n.code}: ${JSON.stringify(n.detail ?? null)}`).join("\n")
    system.push({ kind: "text", text: `NOTICES\n${region}` })
  }
  return {
    system,
    window: inputs.window,
    brief: inputs.brief,
    tools: inputs.tools.map(renderTool),
    carry: inputs.carry,
  }
}
