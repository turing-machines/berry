import { FILE_KINDS, type FileEntry, type FileKind } from "./entry.ts"
import { headFace, shortHex } from "./payload.ts"
import { isObject, type JsonValue, type ProcessesPage, type MapEntryView } from "../../../server/wire.ts"

/**
 * THE PANE MODEL: what can stand beside the conversation. A pane is a
 * value, not a component — the aux dock renders whatever panes the
 * shell holds, and any dock could host any pane. Three kinds:
 *
 * - `head` — another head's whole surface, beside the one you read.
 * - `name` — a `surface/<name>` key's PRESENT face (§12.4): the pane
 *   holds the key and its owning head, never the block — the fold
 *   decides the face, a re-store swaps it in place, a clear takes it
 *   down. Acts return on the owning head (§12.2).
 * - `file` — an addressed artifact opened beside: the entry carries
 *   its display identity, `head` names the surface it was opened
 *   from, so a page's acts have their road.
 * - `block` — one committed block's envelope, opened from the record
 *   surface (§10.6): machine-wide, no head — ids are universal.
 *
 * The arrangement (ordered panes, one active) folds with pure moves —
 * opening an already-open pane activates it, closing the active pane
 * hands focus to its neighbor — and round-trips through JSON for the
 * glass-local arrangement store, read charitably.
 */
export type Pane =
  | Readonly<{ kind: "head"; head: string }>
  | Readonly<{ kind: "name"; head: string; key: string }>
  | Readonly<{ kind: "file"; head: string; entry: FileEntry }>
  | Readonly<{ kind: "block"; block: string }>
  /** §11.17: a live process's published view — the pane holds the
   * PROCESS IDENTITY only; the address resolves through the machine
   * index on every render and dies with the process. */
  | Readonly<{ kind: "live-view"; process: string }>

export const paneId = (pane: Pane): string =>
  pane.kind === "head"
    ? `head:${pane.head}`
    : pane.kind === "name"
      ? `name:${pane.head}/${pane.key}`
      : pane.kind === "block"
        ? `block:${pane.block}`
        : pane.kind === "live-view"
          ? `live:${pane.process}`
          : `file:${pane.entry.block ?? pane.entry.key}`

/** The short label a pane wears on its strip chip. */
export const paneLabel = (pane: Pane): string =>
  pane.kind === "head"
    ? headFace(pane.head)
    : pane.kind === "name"
      ? pane.key.slice("surface/".length)
      : pane.kind === "block"
        ? `#${shortHex(pane.block)}`
        : pane.kind === "live-view"
          ? "live view"
          : pane.entry.name

export type PaneArrangement = Readonly<{ panes: readonly Pane[]; active: string }>

export const EMPTY_ARRANGEMENT: PaneArrangement = { panes: [], active: "" }

/** Opening a pane that already stands activates it; a new one joins at
 * the end and takes focus. */
export const openPane = (arrangement: PaneArrangement, pane: Pane): PaneArrangement => {
  const id = paneId(pane)
  if (arrangement.panes.some((held) => paneId(held) === id)) return { panes: arrangement.panes, active: id }
  return { panes: [...arrangement.panes, pane], active: id }
}

/** THE ONE INSPECTOR: a block pane NAVIGATES in place — opening a
 * block REPLACES the standing block pane at its position instead of
 * stacking one-shot panes (a parent walk once left a pile of digest
 * chips); without one standing it joins like any pane. The dock keeps
 * at most one inspector: the master–detail's detail follows the
 * selection, and leaving the record leaves one chip, not a trail. */
export const openBlockPane = (arrangement: PaneArrangement, block: string): PaneArrangement => {
  const pane: Pane = { kind: "block", block }
  const at = arrangement.panes.findIndex((held) => held.kind === "block")
  if (at === -1) return openPane(arrangement, pane)
  const id = paneId(pane)
  return { panes: arrangement.panes.map((held, index) => (index === at ? pane : held)), active: id }
}

/** Closing the active pane hands focus to the neighbor after it, else
 * the one before; closing the last pane empties the arrangement. */
export const closePane = (arrangement: PaneArrangement, id: string): PaneArrangement => {
  const at = arrangement.panes.findIndex((held) => paneId(held) === id)
  if (at === -1) return arrangement
  const panes = arrangement.panes.filter((_, index) => index !== at)
  if (arrangement.active !== id) return { panes, active: arrangement.active }
  const neighbor = panes[at] ?? panes[at - 1]
  return { panes, active: neighbor === undefined ? "" : paneId(neighbor) }
}

/** THE DOCK VISIBILITY LAW: the dock's openness is the EYE's state,
 * and only an ACT moves it — a RAISE (the user opens or returns to
 * content, the machine presents a fresh face) shows the dock, a FOLD
 * (a chip close, a dead view's cleanup) leaves it where it stood, and
 * an emptied dock hides. Deriving openness from pane COUNT on every
 * arrangement pass was the blink class: each index beat re-opened a
 * dock the user had just closed. */
export type DockAct = "raise" | "fold"

export const dockOpenAfter = (act: DockAct, count: number, stood: boolean): boolean => (count === 0 ? false : act === "raise" ? true : stood)

/** §12.4: the names a head's fold presents — `surface/*` keys of the
 * machine's ONE fold, each carrying its owning head so a pane's acts
 * and re-reads have their road. */
export type SurfaceName = Readonly<{ head: string; key: string; name: string; block: string }>

export const surfacesOf = (head: string, entries: readonly MapEntryView[]): readonly SurfaceName[] =>
  entries.filter((entry) => entry.key.startsWith("surface/")).map((entry) => ({ head, key: entry.key, name: entry.key.slice("surface/".length), block: entry.block }))

/** machine.md's promise, kept: "store the page's block under a
 * `surface/<name>` key and the glass RAISES that name's live face". A
 * naming — or a re-naming: a revision is a new presentation act — that
 * arrives after the glass's baseline is LIVE showing and raises;
 * history never auto-raises: on boot the names stand in the navigator,
 * they do not storm the dock. */
export const freshFaces = (seen: ReadonlyMap<string, string>, surfaces: readonly SurfaceName[]): readonly SurfaceName[] =>
  surfaces.filter((surface) => seen.get(`${surface.head}/${surface.key}`) !== surface.block)

export const facesOf = (surfaces: readonly SurfaceName[]): ReadonlyMap<string, string> =>
  new Map(surfaces.map((surface) => [`${surface.head}/${surface.key}`, surface.block]))

/** The arrangement round-trips through the glass-local store as plain
 * JSON; the reader is charitable — a foreign shape drops the pane, not
 * the arrangement. */
export const jsonOfPane = (pane: Pane): JsonValue => pane as unknown as JsonValue

export const paneOfJson = (value: JsonValue): Pane | undefined => {
  if (!isObject(value)) return undefined
  if (value["kind"] === "head" && typeof value["head"] === "string" && value["head"] !== "") {
    return { kind: "head", head: value["head"] }
  }
  if (value["kind"] === "name" && typeof value["head"] === "string" && typeof value["key"] === "string" && value["key"].startsWith("surface/")) {
    return { kind: "name", head: value["head"], key: value["key"] }
  }
  if (value["kind"] === "block" && typeof value["block"] === "string" && value["block"].startsWith("sha256:")) {
    return { kind: "block", block: value["block"] }
  }
  if (value["kind"] === "live-view" && typeof value["process"] === "string" && value["process"].startsWith("proc:")) {
    return { kind: "live-view", process: value["process"] }
  }
  if (value["kind"] === "file" && typeof value["head"] === "string" && isObject(value["entry"])) {
    const entry = value["entry"]
    const kind = entry["kind"]
    if (typeof kind !== "string" || !(FILE_KINDS as readonly string[]).includes(kind)) return undefined
    if (typeof entry["key"] !== "string" || typeof entry["name"] !== "string" || typeof entry["meta"] !== "string") return undefined
    return {
      kind: "file",
      head: value["head"],
      entry: {
        kind: kind as FileKind,
        key: entry["key"],
        name: entry["name"],
        meta: entry["meta"],
        ...(typeof entry["mediaType"] === "string" ? { mediaType: entry["mediaType"] } : {}),
        ...(typeof entry["uri"] === "string" ? { uri: entry["uri"] } : {}),
        ...(typeof entry["open"] === "string" ? { open: entry["open"] } : {}),
        ...(typeof entry["read"] === "string" ? { read: entry["read"] } : {}),
        ...(typeof entry["block"] === "string" ? { block: entry["block"] } : {}),
      },
    }
  }
  return undefined
}

/** §12: a surface slot may name a PROCESS instead of showable bytes —
 * "put this application on this surface". The named block then carries
 * a slot reference: a json part (or bare payload) holding
 * `{"process": "proc:...", "screen"?: <label>}`. The reader is
 * charitable across the literal-value mints — including the §17
 * Priors husk this display reader alone enumerates: ONE text part
 * whose entire strict-JSON value is an object with keys ⊆ {process,
 * screen} and a valid reference (a live model stored the reference as
 * a JSON-encoded string, the mint made a text part, and the dock
 * showed the literal line). Anything else — extra keys, prose around
 * the JSON, a bad id — stays a block and shows as itself. */
export const slotProcessOf = (payload: JsonValue): string | undefined => {
  const referenced = (value: JsonValue): string | undefined =>
    isObject(value) && typeof value["process"] === "string" && value["process"].startsWith("proc:") ? value["process"] : undefined
  const huskOf = (text: string): string | undefined => {
    const lead = text.trim()
    if (!lead.startsWith("{")) return undefined
    let parsed: JsonValue
    try {
      parsed = JSON.parse(lead) as JsonValue
    } catch {
      return undefined
    }
    if (!isObject(parsed) || !Object.keys(parsed).every((key) => key === "process" || key === "screen")) return undefined
    return referenced(parsed)
  }
  if (!isObject(payload)) return undefined
  const direct = referenced(payload)
  if (direct !== undefined) return direct
  const parts = payload["parts"]
  if (Array.isArray(parts)) {
    const held = parts.filter((part) => isObject(part))
    for (const part of held) {
      if (part["kind"] === "json") {
        const reference = referenced(part["value"] as JsonValue)
        if (reference !== undefined) return reference
      }
    }
    // The enumerated husk reads only when the text stands ALONE — one
    // part, nothing beside it: a page whose words merely contain a
    // reference is a page, never a slot.
    if (held.length === 1 && held[0]?.["kind"] === "text" && typeof held[0]["text"] === "string") {
      return huskOf(held[0]["text"])
    }
  }
  return undefined
}

/** §11.17: one published live view as the shell's index holds it — the
 * registry's answer per head, url included; dies with the process.
 * §12.8: `transport` is stated by the machine — embed/cast pages
 * frame, an attach wire is CONNECTED and hosted, never framed.
 * §12.12: the evidence rides the machine's ONE snapshot verbatim —
 * this reader drops nothing (a dropped `host` field once made a
 * fallback window and an in-dock pane the same fact). */
export type LiveViewEntry = Readonly<{
  head: string
  line: string
  process: string
  url: string
  title: string
  raise: boolean
  transport: "embed" | "cast" | "attach"
  attach?: Readonly<{ offer: string; host?: string; hostConnected: boolean; driverConnected: boolean }>
  cast?: Readonly<{ watching: boolean }>
}>

export const liveViewsOf = (head: string, line: string, page: ProcessesPage): readonly LiveViewEntry[] =>
  page.processes.flatMap((entry) =>
    entry.view === undefined
      ? []
      : [
          {
            head,
            line,
            process: entry.process,
            url: entry.view.url,
            title: entry.view.title,
            raise: entry.view.raise,
            transport: entry.view.transport,
            ...(entry.view.attach === undefined ? {} : { attach: entry.view.attach }),
            ...(entry.view.cast === undefined ? {} : { cast: entry.view.cast }),
          },
        ],
  )

/** §12: the head's LIVE process ids, views or not — the glass's road
 * to telling "live, no view published" from "ended" at a surface slot
 * (the two once collapsed into one dead face). */
export const liveProcessIdsOf = (page: ProcessesPage): readonly string[] => page.processes.map((entry) => entry.process)

/** docs/LIVE.md: a head's stream door as the index carries it — the
 * MECHANISM's facts verbatim; what the glass builds on top (a call, a
 * listener, anything) is the application's own vocabulary. */
export type StreamEntry = Readonly<{ head: string; line: string; url: string; label: string; connected: boolean }>

export const streamOf = (head: string, line: string, page: ProcessesPage): readonly StreamEntry[] =>
  page.stream === undefined ? [] : [{ head, line, url: page.stream.url, label: page.stream.label, connected: page.stream.connected }]

/** §11.17 raise: shown ONCE per published address — a user who closes
 * the pane is not fought until the process republishes a different
 * address; the first index snapshot is the baseline, like faces. */
export const freshViews = (seen: ReadonlyMap<string, string>, views: readonly LiveViewEntry[]): readonly LiveViewEntry[] =>
  views.filter((view) => view.raise && seen.get(view.process) !== view.url)

/** THE TAB IS THE EYE'S CLOSE (§12.8): a slot lives while its view is
 * reserved to this shell's offer AND its tab stands in the
 * arrangement — switching tabs keeps the guest (content and audio
 * intact), CLOSING the tab extinguishes it like a real browser tab:
 * the guest dies, the wire closes, the machine honestly sees the host
 * depart and the view waits. The PROCESS stays the machine's — a
 * closed eye never silently kills the agent's arm; reopening from the
 * navigator re-lights the slot on the remembered address. */
export const slotViewsOf = (views: readonly LiveViewEntry[], panes: readonly Pane[], offer: string): readonly LiveViewEntry[] =>
  views.filter(
    (view) =>
      view.transport === "attach" &&
      view.attach?.offer === offer &&
      panes.some((pane) => pane.kind === "live-view" && pane.process === view.process),
  )

export const viewsSeen = (views: readonly LiveViewEntry[]): ReadonlyMap<string, string> =>
  new Map(views.map((view) => [view.process, view.url]))
