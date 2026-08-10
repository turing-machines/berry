import { isObject, type BlockView, type JsonValue, type RecordPage } from "./api"
import { BLOCK_BLOB, BLOCK_MESSAGE, BLOCK_PROCESS, PROVENANCE_MODEL } from "../../server/wire"

/**
 * The fold from the head's record to feed rows. The record is the truth;
 * this derives a view and invents nothing: user landings resolve through
 * `referenced`, a Model call and its result share one card, machine
 * plumbing (seed and branch-setup bind pairs) stays out of the chat.
 * Attachments are one reading for every role (§3.6): a block part whose
 * target is a blob descriptor is media; a JSON part carrying `closure`
 * is a landed bundle with its roots.
 */
export type ClosureRootView = Readonly<{ id: string; type?: string; role?: string; text?: string }>

export type AttachmentView =
  | Readonly<{ kind: "media"; block: string; mediaType: string; size: number; name?: string }>
  | Readonly<{ kind: "closure"; blocks: number; present: number; roots: readonly ClosureRootView[] }>

export type FeedItem =
  | Readonly<{ kind: "bubble"; id: string; side: "user" | "assistant"; text: string; attachments?: readonly AttachmentView[] }>
  | Readonly<{ kind: "card"; id: string; title: string; body: string; tone: "ok" | "bad" | "pending" | "info" }>

const CLIP = 600

export const clip = (text: string): string => (text.length > CLIP ? `${text.slice(0, CLIP)}…` : text)

const pretty = (value: JsonValue | undefined): string => {
  if (value === undefined) return ""
  const text = JSON.stringify(value, null, 1) ?? ""
  return clip(text)
}

const partsOf = (payload: JsonValue): readonly JsonValue[] => {
  if (!isObject(payload) || !Array.isArray(payload["parts"])) return []
  return payload["parts"]
}

const textOf = (payload: JsonValue): string =>
  partsOf(payload)
    .flatMap((part) => (isObject(part) && part["kind"] === "text" && typeof part["text"] === "string" ? [part["text"]] : []))
    .join("")

const jsonPartOf = (payload: JsonValue): JsonValue | undefined => {
  for (const part of partsOf(payload)) {
    if (isObject(part) && part["kind"] === "json") return part["value"]
  }
  return undefined
}

const blockPartOf = (payload: JsonValue): string | undefined => {
  for (const part of partsOf(payload)) {
    if (isObject(part) && part["kind"] === "block" && typeof part["block"] === "string") return part["block"]
  }
  return undefined
}

const roleOf = (block: BlockView): string =>
  block.type === BLOCK_MESSAGE && isObject(block.payload) && typeof block.payload["role"] === "string" ? block.payload["role"] : ""

/** The one attachment reading (§3.6), the same for every role: a JSON
 * part carrying `closure` is a landed bundle (its roots resolve through
 * `referenced` into compact natures); a block part whose target is a
 * blob descriptor is media, its display name riding as descriptor
 * provenance (§3.7). Closure roots never double as media tiles. */
export const attachmentsOf = (payload: JsonValue, referenced: RecordPage["referenced"]): readonly AttachmentView[] => {
  const views: AttachmentView[] = []
  const closureRoots = new Set<string>()
  for (const part of partsOf(payload)) {
    if (!isObject(part)) continue
    if (part["kind"] === "json" && isObject(part["value"]) && isObject(part["value"]["closure"])) {
      const closure = part["value"]["closure"]
      const rootIds = Array.isArray(closure["roots"]) ? closure["roots"].filter((id): id is string => typeof id === "string") : []
      for (const id of rootIds) closureRoots.add(id)
      views.push({
        kind: "closure",
        blocks: typeof closure["blocks"] === "number" ? closure["blocks"] : rootIds.length,
        present: typeof closure["present"] === "number" ? closure["present"] : 0,
        roots: rootIds.map((id): ClosureRootView => {
          const target = referenced[id]
          if (target === undefined) return { id }
          const text = target.type === BLOCK_MESSAGE ? clip(textOf(target.payload)).slice(0, 80) : ""
          return { id, type: target.type, ...(roleOf(target) === "" ? {} : { role: roleOf(target) }), ...(text === "" ? {} : { text }) }
        }),
      })
      continue
    }
    if (part["kind"] !== "block" || typeof part["block"] !== "string" || closureRoots.has(part["block"])) continue
    const target = referenced[part["block"]]
    if (target === undefined || target.type !== BLOCK_BLOB || !isObject(target.payload)) continue
    const data = isObject(target.provenance.data) ? target.provenance.data : undefined
    const name = typeof data?.["name"] === "string" ? data["name"] : undefined
    views.push({
      kind: "media",
      block: part["block"],
      mediaType: typeof target.payload["mediaType"] === "string" ? target.payload["mediaType"] : "application/octet-stream",
      size: typeof target.payload["size"] === "number" ? target.payload["size"] : 0,
      ...(name === undefined ? {} : { name }),
    })
  }
  return views
}

/** One landed block, rendered by what it is — a message speaks, a
 * process record reports, everything else shows its structured view. */
const landedItem = (id: string, target: BlockView, referenced: RecordPage["referenced"]): FeedItem => {
  if (target.type === BLOCK_MESSAGE) {
    const role = roleOf(target)
    const text = textOf(target.payload)
    const value = jsonPartOf(target.payload)
    if (isObject(value) && typeof value["fault"] === "string") {
      return { kind: "card", id, title: `fault ${value["fault"]}`, body: pretty(value["detail"] ?? value["act"] ?? null), tone: "bad" }
    }
    if (isObject(value) && typeof value["screen"] === "string") {
      return { kind: "card", id, title: "screen act", body: pretty(value["event"] ?? null), tone: "info" }
    }
    const attachments = attachmentsOf(target.payload, referenced)
    if (text !== "" || attachments.length > 0) {
      return {
        kind: "bubble",
        id,
        side: role === "assistant" ? "assistant" : "user",
        text,
        ...(attachments.length === 0 ? {} : { attachments }),
      }
    }
    return { kind: "card", id, title: role === "" ? target.type : role, body: pretty(target.payload), tone: "info" }
  }
  if (target.type === BLOCK_PROCESS && isObject(target.payload)) {
    const event = String(target.payload["event"] ?? "")
    const path = typeof target.payload["path"] === "string" ? ` ${target.payload["path"]}` : ""
    if (event === "exit") {
      return { kind: "card", id, title: "process exit", body: `code ${String(target.payload["code"])}`, tone: "info" }
    }
    if (event === "lost") return { kind: "card", id, title: "process lost", body: "no exit was observed", tone: "bad" }
    const part = target.payload["part"]
    const body = isObject(part) && typeof part["text"] === "string" ? clip(part["text"]) : pretty(part)
    return { kind: "card", id, title: `process ${event}${path}`, body, tone: "info" }
  }
  if (target.type === BLOCK_BLOB && isObject(target.payload)) {
    return { kind: "card", id, title: `blob ${String(target.payload["mediaType"] ?? "")}`, body: `${String(target.payload["size"] ?? "?")} bytes`, tone: "info" }
  }
  return { kind: "card", id, title: target.type, body: pretty(target.payload), tone: "info" }
}

/** A non-success shows everything it holds: the fault's code and detail,
 * and every diagnostic part's own text — a card that hides the evidence
 * sends the reader to the raw record for what the result already carries. */
const resultSummary = (
  payload: { readonly [key: string]: JsonValue },
  referenced: RecordPage["referenced"],
): Readonly<{ line: string; tone: "ok" | "bad" }> => {
  const status = String(payload["status"] ?? "")
  if (status === "ok") {
    const fields = Object.keys(payload)
      .filter((key) => key !== "role" && key !== "call" && key !== "status")
      .sort()
    return { line: `ok${fields.length > 0 ? ` · ${fields.join(", ")}` : ""}`, tone: "ok" }
  }
  const fault = payload["fault"]
  const code = isObject(fault) && typeof fault["code"] === "string" ? fault["code"] : status
  const detail = isObject(fault) && fault["detail"] !== undefined ? ` ${clip(JSON.stringify(fault["detail"]) ?? "")}` : ""
  const evidence: string[] = []
  const parts = payload["parts"]
  if (Array.isArray(parts)) {
    for (const part of parts.slice(0, 4)) {
      if (!isObject(part) || typeof part["block"] !== "string") continue
      const target = referenced[part["block"]]
      if (target === undefined || target.type !== BLOCK_PROCESS || !isObject(target.payload)) continue
      const unit = target.payload["part"]
      if (isObject(unit) && typeof unit["text"] === "string") evidence.push(clip(unit["text"]))
    }
  }
  return { line: [`${status} · ${code}${detail}`, ...evidence].join("\n"), tone: "bad" }
}

export const buildFeed = (page: RecordPage): readonly FeedItem[] => {
  const items: FeedItem[] = []
  const cards = new Map<string, { item: FeedItem & { kind: "card" }; at: number; shown: boolean }>()

  for (const block of page.record) {
    if (block.type !== BLOCK_MESSAGE || !isObject(block.payload)) {
      items.push({ kind: "card", id: block.id, title: block.type, body: pretty(block.payload), tone: "info" })
      continue
    }
    const role = roleOf(block)

    if (role === "user") {
      const wrapped = blockPartOf(block.payload)
      if (wrapped !== undefined) {
        const target = page.referenced[wrapped]
        items.push(target === undefined ? { kind: "card", id: block.id, title: "block", body: wrapped, tone: "info" } : landedItem(block.id, target, page.referenced))
        continue
      }
      const text = textOf(block.payload)
      if (text !== "") {
        items.push({ kind: "bubble", id: block.id, side: "user", text })
        continue
      }
      items.push(landedItem(block.id, block, page.referenced))
      continue
    }

    if (role === "assistant") {
      const text = textOf(block.payload)
      // §3.6: an assistant pass that produced media references its own
      // descriptors — the same one attachment reading as user landings.
      const attachments = attachmentsOf(block.payload, page.referenced)
      if (text !== "" || attachments.length > 0) {
        items.push({ kind: "bubble", id: block.id, side: "assistant", text, ...(attachments.length === 0 ? {} : { attachments }) })
      }
      continue
    }

    if (role === "tool_call") {
      const shown = block.provenance.kind === PROVENANCE_MODEL // machine plumbing (seed, branch setup) stays out
      const tool = String(block.payload["tool"] ?? "")
      const repeated = typeof block.payload["repeated"] === "number" ? ` ×${block.payload["repeated"]}` : ""
      const card = {
        item: {
          kind: "card" as const,
          id: block.id,
          title: `${tool}${repeated}`,
          body: pretty(block.payload["input"] ?? null),
          tone: "pending" as const,
        },
        at: items.length,
        shown,
      }
      cards.set(block.id, card)
      if (shown) items.push(card.item)
      continue
    }

    if (role === "tool_result") {
      const call = typeof block.payload["call"] === "string" ? block.payload["call"] : ""
      const summary = resultSummary(block.payload, page.referenced)
      const open = cards.get(call)
      if (open === undefined) {
        items.push({ kind: "card", id: block.id, title: "result", body: summary.line, tone: summary.tone })
        continue
      }
      const settledCard: FeedItem & { kind: "card" } = {
        ...open.item,
        body: `${open.item.body}\n${summary.line}`,
        tone: summary.tone,
      }
      if (open.shown) items[open.at] = settledCard
      continue
    }

    if (role === "system") continue // standing prompt content projects as context, never as chat

    const text = textOf(block.payload)
    items.push({ kind: "card", id: block.id, title: role === "" ? "message" : role, body: text === "" ? pretty(block.payload) : clip(text), tone: "info" })
  }

  return items
}
