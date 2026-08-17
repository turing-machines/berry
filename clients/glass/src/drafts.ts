import { isObject, type JsonValue } from "../../../server/wire.ts"
import { coalescedStore } from "./coalesced-store.ts"

/**
 * PER-HEAD COMPOSER DRAFTS: the words not yet sent survive a dock
 * swap, a head switch and a reload. Glass-local memory under its OWN
 * storage key — the shell writes the layout, the composer writes the
 * drafts, and two owners never race over one record. The reader is
 * charitable: garbage falls back to nothing, a foreign entry drops
 * alone; losing a draft loses typing, never a fact — the machine
 * records nothing until the send lands.
 *
 * §5.13: drafts were typed TOWARD a record line — a head name is only
 * meaningful on the line it lived on, and a fresh line re-mints the
 * same names. The record carries its line; the shell binds it when
 * /heads answers, and a differing line drops every draft.
 */
const STORAGE_KEY = "berry.drafts"

export type Drafts = Readonly<{ [head: string]: string }>

/** The stored record: the drafts and the line they were typed toward
 * ("" until a shell ever bound one). */
export type DraftsRecord = Readonly<{ line: string; drafts: Drafts }>

const NO_DRAFTS: DraftsRecord = { line: "", drafts: {} }

/** The charitable reader: any text in, a whole record out. */
export const readDrafts = (text: string | null): DraftsRecord => {
  if (text === null) return NO_DRAFTS
  let parsed: JsonValue
  try {
    parsed = JSON.parse(text) as JsonValue
  } catch {
    return NO_DRAFTS
  }
  if (!isObject(parsed) || parsed["v"] !== 1 || !isObject(parsed["drafts"])) return NO_DRAFTS
  return {
    line: typeof parsed["line"] === "string" ? parsed["line"] : "",
    drafts: Object.fromEntries(
      Object.entries(parsed["drafts"]).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== ""),
    ),
  }
}

export const writeDrafts = (record: DraftsRecord): string => JSON.stringify({ v: 1, line: record.line, drafts: record.drafts })

/** §5.13: the pure decision — the first sighting binds the record to
 * its line, the same line keeps it, a DIFFERENT line drops every
 * draft: they addressed a dead line's conversations. */
export const rebindDrafts = (record: DraftsRecord, line: string): DraftsRecord => {
  if (line === "" || record.line === line) return record
  if (record.line === "") return { line, drafts: record.drafts }
  return { line, drafts: {} }
}

const store = coalescedStore<DraftsRecord>(STORAGE_KEY, readDrafts, writeDrafts)

/** §5.13: the shell binds the drafts to the line the machine names —
 * a differing line drops them at once, before any composer reads. */
export const bindDraftsLine = (line: string): void => {
  const held = store.held()
  const next = rebindDrafts(held, line)
  if (next === held) return
  store.flush(next) // the drop must not lose a race to a reload
}

export const loadDraft = (head: string): string => store.held().drafts[head] ?? ""

/** Writes coalesce per keystroke burst; an empty text clears the entry. */
export const saveDraft = (head: string, text: string): void => {
  const record = store.held()
  const drafts: { [head: string]: string } = { ...record.drafts }
  if (text === "") delete drafts[head]
  else drafts[head] = text
  store.save({ line: record.line, drafts })
}
