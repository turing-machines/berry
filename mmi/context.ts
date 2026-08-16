import type { JsonValue } from "../core/json.ts"
import { isJsonObject } from "../core/json.ts"
import type { Fault } from "../core/fault.ts"
import { fault } from "../core/fault.ts"
import type { BlobId, BlockId, Bytes } from "../core/codec.ts"
import { utf8Strict } from "../core/codec.ts"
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
  /** docs/LIVE.md: the composition's admitted STREAMING model is
   * invisible state — no door lists which refs stream, so without the
   * statement the dial gesture is a guess; stated, the sandwich
   * (store → run → restore) follows from what the model already
   * knows. Unwired states nothing. */
  live?: Readonly<{ provider: string; model: string }> | undefined
  /** §10.9 THE OWED ANSWER STANDS, at the decision point: the spawned
   * heads whose send is the latest word between you — the SPAWNED
   * region alone was ignored by a live model three passes deep (it
   * built the site, told its own chat, and the caller heard nothing);
   * the brief's tail is the last thing the sampler reads. */
  owed?: readonly string[] | undefined
}>

/** §10.14/§21: early enough to compact deliberately before the hard
 * size boundary makes the oldest context disappear without a summary. */
export const WINDOW_PRESSURE_PERCENT = 70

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
  const pressure =
    window !== undefined && window.max > 0 && window.size * 100 >= window.max * WINDOW_PRESSURE_PERCENT
      ? "Window pressure is high: before unrelated work, emit a concise continuity summary, store it under prefix/memory/*, then set window/after to that store ack's block id; keep on-demand manuals under free keys such as skills/* and load them only when needed. "
      : ""
  const bench = gauges.bench === undefined ? "" : `Bench root: ${gauges.bench} (file-tool paths are relative to it; bash starts there). `
  const live =
    gauges.live === undefined
      ? ""
      : `Live model: a head whose model/config selects {"model":{"provider":"${gauges.live.provider}","model":"${gauges.live.model}"}} STREAMS speech both ways — every vendor turn is this head's ordinary pass, input and output transcripts land as its own user and assistant blocks, and a client attaches through the stream door. Open one with the equip sandwich in ONE output: sys_store model/config to that value, sys_run (value: any standing key, block id or literal instruction; input: the opening ask — REQUIRED, a head with no first input is never scheduled and never appears; daemon true to serve across turns; name it to address it later), sys_store model/config value "" to restore. Close it later with sys_close. `
  const answering =
    question === "input"
      ? "This pass answers the input that just landed above."
      : "This pass reads the results of your own calls returning above."
  const owed =
    gauges.owed === undefined || gauges.owed.length === 0
      ? ""
      : ` ANSWER OWED to ${gauges.owed.join(", ")}: that head reads ONLY sys_send — your words here never reach it; settle this turn with the sys_send answer, not with chat.`
  return (
    clock +
    spend +
    fill +
    pressure +
    bench +
    live +
    answering +
    " Calls keep the work alive; words without a call put this head to sleep, " +
    "so an announced intention performs nothing." +
    owed
  )
}

/** §9.2's refusal code, minted once beside its owner — the write door
 * (machine/admission.ts) refuses the same class with the same word. */
export const PREFIX_ENTRY_INVALID = "prefix_entry_invalid"

export type PrefixSources = Readonly<{
  block: (id: BlockId) => Block | undefined
  /** §10.4: the byte loader — blob-addressed standing text loads and
   * prices here, BEFORE any provider call; a missing blob faults. */
  blobBytes: (blob: BlobId) => Promise<Bytes | undefined>
  /** §10.5: the one window pool standing text draws FIRST; absent
   * reads unbounded (directly constructed test parts). */
  pool?: Readonly<{ draw(chars: number): boolean; remaining(): number }>
  /** §9.5: the composition's own measure pricing a literal entry. */
  sizeOf?: (block: Block) => number
}>

export type ProjectedPrefix = Readonly<{ entries: readonly MessagePart[]; notices: readonly Fault[] }>

/**
 * Prefix projection (§9.2) — ONE walk prices and projects: accepts
 * addressed `system`, `user` or `assistant` messages — ordered parts as
 * system entries — and a blob whose bytes decode as UTF-8 text as one
 * system entry; any other blob faults; `tool_call` and `tool_result`
 * never project. Every entry is a block (§8.1). §10.5: each entry draws
 * the pool as it projects — an over-window entry is SKIPPED with its
 * stated notice, a lawful degrade, never a structural fault. The old
 * form walked twice — a pricer that stayed silent so a second walk
 * could fault, each deferring to the other.
 */
export const projectPrefix = async (view: StoreView, sources: PrefixSources): Promise<ProjectedPrefix> => {
  const projected: { key: string; parts: readonly MessagePart[] }[] = []
  const notices: Fault[] = []
  const overWindow = (key: string, block: BlockId, chars: number): void => {
    notices.push({
      code: "prefix_over_window",
      detail: {
        key,
        block,
        chars,
        window: sources.pool?.remaining() ?? 0,
        mend: "the standing entry exceeds the window — store a distilled note under the key (or clear it); the full content stays addressable at its block",
      },
    })
  }
  // §9.3: pricing walks canonical key byte order — the pool grants in
  // one deterministic order however the output is arranged below.
  for (const entry of inCanonicalKeyOrder(view)) {
    if (classifyKey(entry.key).kind !== "prefix") continue
    const block = sources.block(entry.block)
    if (block === undefined) throw fault("block_unknown", { block: entry.block })
    if (block.type === MESSAGE_TYPE) {
      const message = decodeMessage(block.payload)
      if (message.role === "tool_call" || message.role === "tool_result") {
        throw fault(PREFIX_ENTRY_INVALID, { key: entry.key, observed: message.role, expected: "system|user|assistant" })
      }
      const chars = sources.sizeOf?.(block) ?? 0
      if (sources.pool !== undefined && !sources.pool.draw(chars)) {
        overWindow(entry.key as string, entry.block, chars)
        continue
      }
      // §10.2: stored parts carry pins only — a block part projects as
      // its canonical structured view, never a bare bracketed id on the
      // wire.
      projected.push({ key: entry.key as string, parts: projectParts(sources.block, message.parts) })
      continue
    }
    if (block.type === BLOB_TYPE) {
      const record = decodeBlobRecord(block.payload)
      const bytes = await sources.blobBytes(record.blob)
      if (bytes === undefined) throw fault("blob_bytes_missing", { blob: record.blob })
      let text: string
      try {
        text = utf8Strict.decode(bytes)
      } catch {
        throw fault("prefix_blob_not_text", { key: entry.key, blob: record.blob, mediaType: record.mediaType })
      }
      if (sources.pool !== undefined && !sources.pool.draw(text.length)) {
        overWindow(entry.key as string, entry.block, text.length)
        continue
      }
      projected.push({ key: entry.key as string, parts: [{ kind: "text", text }] })
      continue
    }
    throw fault(PREFIX_ENTRY_INVALID, { key: entry.key, observed: block.type, expected: "message or blob" })
  }
  // §9.3/§10.9: the head's OWN entry stands LAST — closest to the
  // conversation. The entry is the head's standing prompt (§13.3);
  // alphabetical order buried a spawned head's persona under fifteen
  // thousand characters of inherited machine law on a live trajectory,
  // and the head answered as the manual instead of as itself.
  projected.sort((a, b) => Number(a.key === (PREFIX_ENTRY_KEY as string)) - Number(b.key === (PREFIX_ENTRY_KEY as string)))
  return { entries: projected.flatMap((p) => p.parts), notices }
}

/** §10.9: one line of the STORE region — a free key and its nature. */
export type StoreListing = Readonly<{ key: string; nature: JsonValue }>

/** §10.9: one line of the SPAWNED region — a live spawned head and the
 * lifecycle its standing note declares. `awaits` is THE OWED ANSWER
 * STANDS: its send is the latest word between you and this head. */
export type SpawnedHead = Readonly<{ head: string; daemon: boolean; awaits?: true }>

/** §12.13: one structural attach offer a client announced — opaque
 * strings end to end: the machine matches `offer` by equality at the
 * §12.8 reservation and never interprets `wire` or `presentation`;
 * the model copies the offer name into its spawn ask. */
export type AttachOffer = Readonly<{ offer: string; wire: string; presentation: string }>

/** A client's own statement of what it is and can render (§10.8) —
 * scrubbed and capped by Machine, asserted on nobody's behalf; attach
 * offers ride beside the prose so road choice reads facts, not
 * guesses about what a client renders. */
export type Announcement = Readonly<{ client: string; statement: string; attach?: readonly AttachOffer[] }>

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
  processes?: readonly Readonly<{
    process: string
    face: string
    /** §12.12: the view's ONE evidence snapshot — the same facts
     * /processes serves, so the model and the glass read one truth. */
    view?: Readonly<{
      title: string
      raise: boolean
      transport: string
      attach?: Readonly<{ offer: string; host?: string; hostConnected: boolean; driverConnected: boolean }>
      cast?: Readonly<{ watching: boolean }>
    }>
  }>[]
  /** §10.9: the SPAWNED region — the head's own LIVE spawned heads, the
   * same invisible-state law: a live spawner hand-kept a store ledger
   * of the four research lines it had launched, bookkeeping the record
   * already held. Derived at composition (§8.4), never stored: the
   * note IS the link (§6.7), so a cleared note unlinks and a closed
   * head leaves the region by construction. */
  spawned?: readonly SpawnedHead[]
  announcements: readonly Announcement[]
  window: readonly WindowMessage[]
  brief: string
  tools: readonly ProjectedTool[]
  carry: JsonValue | null
  /** Deterministic context notices (§14.5): malformed optional
   * projections named without blocking the rest. */
  notices?: readonly Fault[]
}>

/** §12.12: a view's state in words — every clause derives from a fact
 * a register proves; nothing here may outrun the snapshot. `raise`
 * never renders at all: a request is not a presentation. */
const viewEvidence = (view: Readonly<{ attach?: Readonly<{ offer: string; host?: string; hostConnected: boolean; driverConnected: boolean }>; cast?: Readonly<{ watching: boolean }> }>): string => {
  if (view.attach !== undefined) {
    const attach = view.attach
    if (!attach.hostConnected) {
      return `; waiting for a host — reserved to offer "${attach.offer}"${attach.host === undefined ? "" : `, tenancy held by departed client "${attach.host}"`}`
    }
    return `; hosted by client "${attach.host ?? "unknown"}"${attach.driverConnected ? "; driver connected — operational" : "; driver not connected"}`
  }
  if (view.cast !== undefined) return view.cast.watching ? "; a viewer is watching" : "; no viewer connected"
  return "; published — whether a client presents it is not evidenced here"
}

/**
 * One composed message order (§10.9): the identity prefix, then Prefix
 * entries in canonical key order, then the STORE, PROCESSES, SPAWNED,
 * ANNOUNCEMENTS and NOTICES regions (each absent when empty), then Window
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
        // §11.17/§12.12: a published view states its TITLE and its
        // EVIDENCE beside the process — never the address, and never a
        // claim: "shown to the user" once rendered unconditionally
        // here while the real host was a fallback window, and the
        // model narrated dock success over it. Every word below
        // derives from the one snapshot the registers prove.
        const view = p.view === undefined ? "" : ` — live view "${p.view.title}" (${p.view.transport}${viewEvidence(p.view)})`
        return `${p.process} — LIVE${p.face === "" ? "" : ` — ${p.face}`}${twins > 1 ? ` (one of ${twins} LIVE of this same program)` : ""}${view}`
      })
      .join("\n")
    system.push({ kind: "text", text: `PROCESSES\n${region}\nsys_stdin feeds one, sys_stop ends one; a port a LIVE server holds stays held until you stop it.` })
  }
  if (inputs.spawned !== undefined && inputs.spawned.length > 0) {
    // §10.9 THE OWED ANSWER STANDS: a head deep in tool passes forgot
    // whom it owed a reply the moment the delivery's reply road left
    // the recent window — the debt is derived and stated here every
    // pass, and leaves by construction once answered or once the head
    // closes.
    const region = inputs.spawned
      .map(
        (s) =>
          `${s.head} — LIVE${s.daemon ? " (daemon)" : ""}${s.awaits === true ? " — ANSWER OWED: its send is the latest word between you; your own chat never reaches it, sys_send does" : ""}`,
      )
      .join("\n")
    system.push({ kind: "text", text: `SPAWNED\n${region}\nsys_send feeds one, sys_close ends one; a closing head delivers its last word here on its own.` })
  }
  if (inputs.announcements.length > 0) {
    // §12.13: offers render structurally — the model copies an offer
    // name into its attach ask instead of inferring hosting ability
    // from prose (a live line read "the web glass in an Electron
    // window" and confabulated which transports the client renders).
    const region = inputs.announcements
      .map((a) => {
        const offers = (a.attach ?? []).map((held) => `\n  attach offer "${held.offer}" — wire ${held.wire}, presentation ${held.presentation}`).join("")
        return `${a.client}: ${a.statement}${offers}`
      })
      .join("\n")
    system.push({ kind: "text", text: `ANNOUNCEMENTS\n${region}` })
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
