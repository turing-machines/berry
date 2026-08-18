import { isObject, PART_BLOCK, PART_JSON, PART_TEXT, type JsonValue } from "../../../server/wire.ts"

/**
 * THE ONE PAYLOAD READER: every glass surface that turns a stored
 * payload into human lines reads HERE — the feed, the record surface
 * and the block inspector once carried three respellings (two salient
 * caps, two pretty caps, five digest cuts) that drifted one number at
 * a time. React-free, so the laws witness under node.
 */

/** The glass's one face of a digest — 12 hex, the same width the
 * machine's own presentation cuts (server/display/face.ts shortId). */
export const shortHex = (id: string): string => id.slice("sha256:".length, "sha256:".length + 12)

/** The face of a head name: a machine-minted name ends in the minting
 * call's full 64-hex digest (§6.6) — presentation cuts it to the same
 * 12 hex as every digest face; a human-chosen name shows whole. A live
 * dialed line once filled the navigator column with run/<64 hex>. */
export const headFace = (name: string): string => name.replace(/([0-9a-f]{64})$/, (hex) => hex.slice(0, 12))

export const partsOf = (payload: JsonValue): readonly JsonValue[] => {
  if (!isObject(payload) || !Array.isArray(payload["parts"])) return []
  return payload["parts"]
}

export const textOf = (payload: JsonValue): string =>
  partsOf(payload)
    .flatMap((part) => (isObject(part) && part["kind"] === PART_TEXT && typeof part["text"] === "string" ? [part["text"]] : []))
    .join("")

export const jsonPartOf = (payload: JsonValue): JsonValue | undefined => {
  for (const part of partsOf(payload)) {
    if (isObject(part) && part["kind"] === PART_JSON) return part["value"]
  }
  return undefined
}

export const blockPartOf = (payload: JsonValue): string | undefined => {
  for (const part of partsOf(payload)) {
    if (isObject(part) && part["kind"] === PART_BLOCK && typeof part["block"] === "string") return part["block"]
  }
  return undefined
}

/** The full structured face, one cap: a reading surface shows the whole
 * value; only a pathological payload is cut, its size stated instead of
 * a silent trim. */
export const PRETTY_CAP = 20_000

export const pretty = (value: JsonValue | undefined): string => {
  if (value === undefined) return ""
  const text = JSON.stringify(value, null, 1) ?? ""
  return text.length > PRETTY_CAP ? `${text.slice(0, PRETTY_CAP)}… (${text.length} chars)` : text
}

/** The collapsed face of a value: strings clip by themselves, nesting
 * folds to {…}/[n] — a cut lands between tokens, never inside one. */
export const previewOf = (value: JsonValue | undefined, depth = 2): string => {
  if (value === undefined) return ""
  if (value === null || typeof value === "number" || typeof value === "boolean") return String(value)
  if (typeof value === "string") {
    const flat = value.replace(/\s+/g, " ").trim()
    return JSON.stringify(flat.length > 72 ? `${flat.slice(0, 72)}…` : flat)
  }
  if (Array.isArray(value)) {
    if (depth === 0) return `[${value.length}]`
    const head = value.slice(0, 3).map((member) => previewOf(member as JsonValue, depth - 1))
    return `[${head.join(", ")}${value.length > 3 ? `, …${value.length - 3}` : ""}]`
  }
  const entries = Object.entries(value)
  if (depth === 0) return entries.length === 0 ? "{}" : "{…}"
  const head = entries.slice(0, 6).map(([k, v]) => `${k}: ${previewOf(v as JsonValue, depth - 1)}`)
  return `{${head.join(", ")}${entries.length > 6 ? `, …${entries.length - 6}` : ""}}`
}

/** One line, tighter than a preview — a step row's width is small. */
const previewLine = (text: string): string => {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > 96 ? `${flat.slice(0, 96)}…` : flat
}

/** The one human line of a call: the first string its input carries —
 * a command, a path, a prompt — never braces when a word will do.
 * Deliberately generic: tools are model-defined, so no tool name is
 * special-cased; a wordless input falls back to its compact face. */
export const salientOf = (input: JsonValue | undefined): string => {
  if (input === undefined || input === null) return ""
  if (typeof input === "string") return previewLine(input)
  if (isObject(input)) {
    for (const value of Object.values(input)) {
      if (typeof value === "string" && value.trim() !== "") return previewLine(value)
    }
  }
  return previewOf(input, 1)
}

/** The message family's role — "" when the payload states none. */
export const roleOfPayload = (payload: JsonValue): string =>
  isObject(payload) && typeof payload["role"] === "string" ? payload["role"] : ""

/** The blob family's one face: declared media type, size and the
 * landing name adapter provenance carried — the feed's chips, its
 * blob card and the graph row each respelled these three fields. */
export const blobFaceOf = (
  payload: JsonValue,
  provenance?: Readonly<{ data?: JsonValue }>,
): Readonly<{ mediaType: string | undefined; size: number | undefined; name: string | undefined }> => {
  const body = isObject(payload) ? payload : {}
  const data = provenance !== undefined && isObject(provenance.data) ? provenance.data : undefined
  return {
    mediaType: typeof body["mediaType"] === "string" ? body["mediaType"] : undefined,
    size: typeof body["size"] === "number" ? body["size"] : undefined,
    name: typeof data?.["name"] === "string" ? data["name"] : undefined,
  }
}

/** The process family's one face: the event word, the declaring path
 * and the frame part — the feed card, its evidence walk and the graph
 * row each respelled them. */
export const processFaceOf = (
  payload: JsonValue,
): Readonly<{ event: string; path: string | undefined; part: JsonValue | undefined; text: string | undefined }> => {
  const body = isObject(payload) ? payload : {}
  const part = body["part"]
  return {
    event: String(body["event"] ?? ""),
    path: typeof body["path"] === "string" ? body["path"] : undefined,
    part,
    text: isObject(part) && typeof part["text"] === "string" ? part["text"] : undefined,
  }
}
