import { isObject, type JsonValue, type StoreEntryView } from "../../server/wire.ts"

/**
 * THE PANE MODEL: what can stand beside the conversation. A pane is a
 * value, not a component — the aux dock renders whatever panes the
 * shell holds, and any dock could host any pane. Three kinds:
 *
 * - `head` — another head's whole surface, beside the one you read.
 * - `name` — a `screen/<name>` key's PRESENT face (§12.4): the pane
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
export type FileEntry = Readonly<{
  kind: "image" | "video" | "audio" | "pdf" | "file" | "screen"
  key: string
  name: string
  meta: string
  mediaType?: string
  uri?: string
  open?: string
  /** §12.4: the READER's road — the door's source gesture; a restored
   * pane keeps it, or the reading column degrades to an identity card. */
  read?: string
  block?: string
}>

export type Pane =
  | Readonly<{ kind: "head"; head: string }>
  | Readonly<{ kind: "name"; head: string; key: string }>
  | Readonly<{ kind: "file"; head: string; entry: FileEntry }>
  | Readonly<{ kind: "block"; block: string }>

export const paneId = (pane: Pane): string =>
  pane.kind === "head"
    ? `head:${pane.head}`
    : pane.kind === "name"
      ? `name:${pane.head}/${pane.key}`
      : pane.kind === "block"
        ? `block:${pane.block}`
        : `file:${pane.entry.block ?? pane.entry.key}`

/** The short label a pane wears on its strip chip. */
export const paneLabel = (pane: Pane): string =>
  pane.kind === "head"
    ? pane.head
    : pane.kind === "name"
      ? pane.key.slice("screen/".length)
      : pane.kind === "block"
        ? `#${pane.block.slice("sha256:".length, "sha256:".length + 8)}`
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

/** §12.4: the names a head's fold presents — `screen/*` keys of the
 * machine's ONE fold, each carrying its owning head so a pane's acts
 * and re-reads have their road. */
export type ScreenName = Readonly<{ head: string; key: string; name: string; block: string }>

export const screensOf = (head: string, entries: readonly StoreEntryView[]): readonly ScreenName[] =>
  entries.filter((entry) => entry.key.startsWith("screen/")).map((entry) => ({ head, key: entry.key, name: entry.key.slice("screen/".length), block: entry.block }))

/** machine.md's promise, kept: "store the page's block under a
 * `screen/<name>` key and the glass RAISES that name's live face". A
 * naming — or a re-naming: a revision is a new presentation act — that
 * arrives after the glass's baseline is LIVE showing and raises;
 * history never auto-raises: on boot the names stand in the navigator,
 * they do not storm the dock. */
export const freshFaces = (seen: ReadonlyMap<string, string>, screens: readonly ScreenName[]): readonly ScreenName[] =>
  screens.filter((screen) => seen.get(`${screen.head}/${screen.key}`) !== screen.block)

export const facesOf = (screens: readonly ScreenName[]): ReadonlyMap<string, string> =>
  new Map(screens.map((screen) => [`${screen.head}/${screen.key}`, screen.block]))

/** The arrangement round-trips through the glass-local store as plain
 * JSON; the reader is charitable — a foreign shape drops the pane, not
 * the arrangement. */
export const jsonOfPane = (pane: Pane): JsonValue => pane as unknown as JsonValue

export const paneOfJson = (value: JsonValue): Pane | undefined => {
  if (!isObject(value)) return undefined
  if (value["kind"] === "head" && typeof value["head"] === "string" && value["head"] !== "") {
    return { kind: "head", head: value["head"] }
  }
  if (value["kind"] === "name" && typeof value["head"] === "string" && typeof value["key"] === "string" && value["key"].startsWith("screen/")) {
    return { kind: "name", head: value["head"], key: value["key"] }
  }
  if (value["kind"] === "block" && typeof value["block"] === "string" && value["block"].startsWith("sha256:")) {
    return { kind: "block", block: value["block"] }
  }
  if (value["kind"] === "file" && typeof value["head"] === "string" && isObject(value["entry"])) {
    const entry = value["entry"]
    const kind = entry["kind"]
    if (kind !== "image" && kind !== "video" && kind !== "audio" && kind !== "pdf" && kind !== "file" && kind !== "screen") return undefined
    if (typeof entry["key"] !== "string" || typeof entry["name"] !== "string" || typeof entry["meta"] !== "string") return undefined
    return {
      kind: "file",
      head: value["head"],
      entry: {
        kind,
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
