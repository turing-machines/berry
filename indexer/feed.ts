/**
 * The projection's feed: the record DOOR, never the disk. The store
 * adapter's log format is private (§5 first adapters), but `GET /graph`
 * serves the whole committed record paged by the stable commit index —
 * append-only makes the cursor durable across restarts — and `GET
 * /bytes` serves a descriptor's bytes. Reading the doors buys what the
 * legacy tail could not: the feed works over any records adapter (or a
 * remote machine) unchanged, inherits the landing redaction by
 * construction (a secret never became a block), and holds nothing in
 * memory beyond the page in hand. The shapes read here are the doors'
 * own documented envelopes — the projection is a CLIENT, and the
 * architecture wall holds it to zero imports from the machine's walls.
 */

/** The doors' own spellings as this client reads them — restated here
 * because the wall holds the projection to zero imports from the
 * machine's walls; the walls witness pins each to its minting home. */
export const DOOR_MESSAGE = "message"
export const DOOR_BLOB = "blob"
export const DOOR_MACHINE_KIND = "machine"

export type Envelope = Readonly<{
  id: string
  type: string
  payload: unknown
  provenance: Readonly<{ kind: string }>
  at: number
}>

export type GraphPage = Readonly<{ total: number; envelopes: readonly Envelope[] }>

const asRecord = (value: unknown): Readonly<{ [key: string]: unknown }> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Readonly<{ [key: string]: unknown }>) : undefined

/** One ascending page: the blocks at graph indexes [cursor, cursor+limit),
 * oldest first — the door pages newest-first, so the page flips. */
export const readGraphPage = async (door: string, cursor: number, limit: number): Promise<GraphPage> => {
  const probe = (await (await fetch(`${door}/graph?before=0&limit=1`)).json()) as { total: number }
  const total = probe.total
  if (cursor >= total) return { total, envelopes: [] }
  const before = Math.min(cursor + limit, total)
  const url = `${door}/graph?before=${before}&limit=${before - cursor}`
  const page = (await (await fetch(url)).json()) as { total: number; blocks: Envelope[] }
  return { total: page.total, envelopes: [...page.blocks].reverse() }
}

/** The record line's identity (§5.13) — half of the sidecar's scope. */
export const readLine = async (door: string): Promise<string> => {
  const heads = (await (await fetch(`${door}/heads`)).json()) as { line: string }
  return heads.line
}

const MIN_TEXT = 24
const TEXT_BLOB_CAP = 256 * 1024

const partsText = (payload: Readonly<{ [key: string]: unknown }>): string | undefined => {
  const parts = payload["parts"]
  if (!Array.isArray(parts)) return undefined
  const texts = parts
    .map((part) => asRecord(part))
    .filter((part) => part !== undefined && part["kind"] === "text" && typeof part["text"] === "string")
    .map((part) => (part as { text: string }).text)
  return texts.length === 0 ? undefined : texts.join("\n")
}

/**
 * What a block offers the index — the card's TUNING, never law: the
 * spoken words of user and assistant messages, the text parts of ok
 * tool results, the decoded text of small textual blobs. Machine
 * provenance stays out (seed plumbing and teachings already stand in
 * the window as prefix); faults, calls, process records and binary
 * bytes stay out. Adapter-landed words — a chat send, a foreign
 * delivery's evidence — enter like any words.
 */
export const indexTextOf = async (envelope: Envelope, door: string): Promise<string | undefined> => {
  const payload = asRecord(envelope.payload)
  if (payload === undefined) return undefined
  let text: string | undefined
  if (envelope.type === DOOR_MESSAGE) {
    if (envelope.provenance.kind === DOOR_MACHINE_KIND) return undefined
    const role = payload["role"]
    if (role === "user" || role === "assistant") text = partsText(payload)
    else if (role === "tool_result" && payload["status"] === "ok") text = partsText(payload)
  } else if (envelope.type === DOOR_BLOB) {
    const mediaType = payload["mediaType"]
    const size = payload["size"]
    if (typeof mediaType === "string" && mediaType.startsWith("text/") && typeof size === "number" && size <= TEXT_BLOB_CAP) {
      const answer = await fetch(`${door}/bytes?block=${envelope.id}`)
      if (answer.ok) text = await answer.text()
    }
  }
  return text !== undefined && text.length >= MIN_TEXT ? text : undefined
}

const CHUNK = 1500

/** Long texts compete as pieces and the block answers (the sidecar
 * dedupes hits by block); the cut prefers a whitespace boundary so a
 * word never tears across two vectors. */
export const chunksOf = (text: string): string[] => {
  const out: string[] = []
  let i = 0
  while (i < text.length) {
    let end = Math.min(i + CHUNK, text.length)
    if (end < text.length) {
      const cut = text.lastIndexOf(" ", end)
      if (cut > i + CHUNK / 2) end = cut
    }
    out.push(text.slice(i, end))
    i = end
  }
  return out
}

/** The role a hit names — presentation beside the address, never law. */
export const kindOf = (envelope: Envelope): string => {
  const payload = asRecord(envelope.payload)
  const role = payload?.["role"]
  return typeof role === "string" ? role : envelope.type
}
