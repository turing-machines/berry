import { isObject, type JsonValue } from "../../server/wire.ts"

/**
 * PER-HEAD COMPOSER DRAFTS: the words not yet sent survive a dock
 * swap, a head switch and a reload. Glass-local memory under its OWN
 * storage key — the shell writes the layout, the composer writes the
 * drafts, and two owners never race over one record. The reader is
 * charitable: garbage falls back to nothing, a foreign entry drops
 * alone; losing a draft loses typing, never a fact — the machine
 * records nothing until the send lands.
 */
const STORAGE_KEY = "berry.drafts"

export type Drafts = Readonly<{ [head: string]: string }>

/** The charitable reader: any text in, a drafts map out. */
export const readDrafts = (text: string | null): Drafts => {
  if (text === null) return {}
  let parsed: JsonValue
  try {
    parsed = JSON.parse(text) as JsonValue
  } catch {
    return {}
  }
  if (!isObject(parsed) || parsed["v"] !== 1 || !isObject(parsed["drafts"])) return {}
  return Object.fromEntries(Object.entries(parsed["drafts"]).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1] !== ""))
}

export const writeDrafts = (drafts: Drafts): string => JSON.stringify({ v: 1, drafts })

type TextStore = Readonly<{ read: () => string | null; write: (text: string) => void }>

const textStore = (): TextStore => {
  const scope = globalThis as { localStorage?: { getItem: (key: string) => string | null; setItem: (key: string, value: string) => void } }
  const local = scope.localStorage
  if (local !== undefined) {
    return {
      read: () => {
        try {
          return local.getItem(STORAGE_KEY)
        } catch {
          return null
        }
      },
      write: (text) => {
        try {
          local.setItem(STORAGE_KEY, text)
        } catch {
          // a full or forbidden storage loses persistence, never the surface
        }
      },
    }
  }
  let held: string | null = null
  return {
    read: () => held,
    write: (text) => {
      held = text
    },
  }
}

const store = textStore()

const SAVE_DELAY_MS = 400

let pending: ReturnType<typeof setTimeout> | undefined
let latest: Drafts | undefined

export const loadDraft = (head: string): string => (latest ?? readDrafts(store.read()))[head] ?? ""

/** Writes coalesce per keystroke burst; an empty text clears the entry. */
export const saveDraft = (head: string, text: string): void => {
  const held = latest ?? readDrafts(store.read())
  const next: { [head: string]: string } = { ...held }
  if (text === "") delete next[head]
  else next[head] = text
  latest = next
  if (pending !== undefined) return
  pending = setTimeout(() => {
    pending = undefined
    if (latest !== undefined) store.write(writeDrafts(latest))
  }, SAVE_DELAY_MS)
}
