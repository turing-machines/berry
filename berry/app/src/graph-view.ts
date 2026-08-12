import { BLOCK_BLOB, BLOCK_MESSAGE, BLOCK_PROCESS, isObject, type GraphBlockView, type JsonValue } from "../../server/wire.ts"

/**
 * THE RECORD SURFACE's pure half: one row per committed block — the
 * fold from an envelope to the line the list draws, the lens that
 * scopes the list and the search that narrows it. Total and
 * charitable: ANY block gets a row (an unknown shape wears its type),
 * so the surface can never lose a fact to a reader. React-free — the
 * laws witness under node; graph-surface.tsx draws.
 */

export type GraphKind = "user" | "assistant" | "system" | "call" | "result" | "file" | "process" | "other"

export type GraphRow = Readonly<{
  id: string
  /** The stable commit index — the record's own order. */
  at: number
  kind: GraphKind
  title: string
  line: string
  meta: string
}>

const short = (id: string): string => id.slice("sha256:".length, "sha256:".length + 8)

const flat = (text: string, cap = 120): string => {
  const folded = text.replace(/\s+/g, " ").trim()
  return folded.length > cap ? `${folded.slice(0, cap)}…` : folded
}

const textOf = (payload: { readonly [key: string]: JsonValue }): string => {
  const parts = payload["parts"]
  if (!Array.isArray(parts)) return ""
  return parts
    .flatMap((part) => (isObject(part) && part["kind"] === "text" && typeof part["text"] === "string" ? [part["text"]] : []))
    .join("")
}

const jsonPartOf = (payload: { readonly [key: string]: JsonValue }): JsonValue | undefined => {
  const parts = payload["parts"]
  if (!Array.isArray(parts)) return undefined
  for (const part of parts) if (isObject(part) && part["kind"] === "json") return part["value"] as JsonValue
  return undefined
}

/** The call's one human line — the first string its input carries. */
const salient = (input: JsonValue | undefined): string => {
  if (typeof input === "string") return flat(input)
  if (isObject(input)) {
    for (const value of Object.values(input)) {
      if (typeof value === "string" && value.trim() !== "") return flat(value)
    }
  }
  return ""
}

const messageRow = (view: GraphBlockView, payload: { readonly [key: string]: JsonValue }, meta: string): GraphRow => {
  const role = typeof payload["role"] === "string" ? payload["role"] : ""
  if (role === "tool_call") {
    return { id: view.id, at: view.at, kind: "call", title: String(payload["tool"] ?? "call"), line: salient(payload["input"]), meta }
  }
  if (role === "tool_result") {
    const status = String(payload["status"] ?? "")
    const fault = payload["fault"]
    const fields = Object.keys(payload)
      .filter((key) => key !== "role" && key !== "call" && key !== "status")
      .sort()
      .join(", ")
    return {
      id: view.id,
      at: view.at,
      kind: "result",
      title: `result · ${status}`,
      line: status === "ok" ? fields : isObject(fault) && typeof fault["code"] === "string" ? fault["code"] : fields,
      meta,
    }
  }
  if (role === "user" || role === "assistant" || role === "system") {
    const value = jsonPartOf(payload)
    const line =
      isObject(value) && typeof value["screen"] === "string"
        ? value["fault"] !== undefined
          ? "screen fault"
          : "screen act"
        : flat(textOf(payload))
    return { id: view.id, at: view.at, kind: role, title: role, line, meta }
  }
  return { id: view.id, at: view.at, kind: "other", title: role === "" ? "message" : role, line: flat(textOf(payload)), meta }
}

/** The one total reading: envelope in, row out — never a dropped block. */
export const rowOf = (view: GraphBlockView): GraphRow => {
  const meta = `${view.provenance.kind} · ${short(view.id)}`
  if (view.type === BLOCK_MESSAGE && isObject(view.payload)) return messageRow(view, view.payload, meta)
  if (view.type === BLOCK_BLOB && isObject(view.payload)) {
    const data = isObject(view.provenance.data) ? view.provenance.data : undefined
    const name = typeof data?.["name"] === "string" ? data["name"] : undefined
    const mediaType = String(view.payload["mediaType"] ?? "bytes")
    return {
      id: view.id,
      at: view.at,
      kind: "file",
      title: name ?? mediaType,
      line: `${mediaType} · ${String(view.payload["size"] ?? "?")} bytes`,
      meta,
    }
  }
  if (view.type === BLOCK_PROCESS && isObject(view.payload)) {
    const part = view.payload["part"]
    const line =
      typeof view.payload["path"] === "string"
        ? view.payload["path"]
        : isObject(part) && typeof part["text"] === "string"
          ? flat(part["text"])
          : ""
    return { id: view.id, at: view.at, kind: "process", title: `process ${String(view.payload["event"] ?? "")}`.trim(), line, meta }
  }
  return { id: view.id, at: view.at, kind: "other", title: view.type, line: "", meta }
}

/** The lenses: the whole record, or one register of it. */
export type GraphLens = "all" | "words" | "work" | "files" | "processes"

export const GRAPH_LENSES: readonly GraphLens[] = ["all", "words", "work", "files", "processes"]

const LENS_KINDS: Readonly<Record<Exclude<GraphLens, "all">, readonly GraphKind[]>> = {
  words: ["user", "assistant", "system"],
  work: ["call", "result"],
  files: ["file"],
  processes: ["process"],
}

export const inLens = (kind: GraphKind, lens: GraphLens): boolean => lens === "all" || LENS_KINDS[lens].includes(kind)

/** The search: one lowercase needle over everything a row shows plus
 * its full id — an id prefix pasted from anywhere finds its block. */
export const rowMatches = (row: GraphRow, query: string): boolean => {
  const needle = query.trim().toLowerCase()
  if (needle === "") return true
  return (
    row.id.toLowerCase().includes(needle) ||
    row.title.toLowerCase().includes(needle) ||
    row.line.toLowerCase().includes(needle) ||
    row.meta.toLowerCase().includes(needle)
  )
}
