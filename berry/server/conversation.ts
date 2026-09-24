import type { World } from "../world/world.ts"
import { Address } from "../memory/address.ts"
import { decodeContent, readEvent, requestId, wakesInput, type Content, type Event } from "../processor/record.ts"
import { decodeJson, isJsonObject } from "../utils/json.ts"
import { RecordedValues } from "../world/recorded-values.ts"
import { parseReference } from "../processor/references.ts"
import { decodeUtf8 } from "../utils/utf8.ts"
import { MessageMedia, mediaParts } from "./media.ts"
import { RETURN_VIA } from "../processor/invocation.ts"
import { contextDescriptorAt } from "../processor/context-descriptor.ts"
import { returnWords } from "../processor/session-view.ts"
import type { WireConversation, WireMessage, WirePart, WireRecording, WireSession } from "./wire.ts"

/** A window onto a session's line, the one law every long feed reads by: the messages older than an event, or
 * from an event on, at most so many. The line is the record's own chain, so a cursor is an event address and
 * two readers with the same cursor read the same page. */
export type ConversationWindow = Readonly<{
  /** Messages older than this event, exclusive: the id of the oldest message a reader holds. */
  before?: Address
  /** Messages from this event on, inclusive, so the boundary message is read again with the clocks that followed
   * it: a person's message takes the admission that followed it, which lands with the reply. */
  since?: Address
  /** At most this many messages, counted from the newer end; absent, the line to its origin. */
  limit?: number
  /** How many events back a `since` is looked for before the reader is told to start over. */
  reach?: number
}>

/** Events walked past a page's oldest message: for the clock that message takes, and for the file versions the
 * page's links name, which were observed before it; and at most `REPLY_REACH` looking for the reply before it, whose
 * returned attachments are not the page's. A walk to the previous reply alone read a whole silent task's line on
 * every refresh while the chat waited for it (staging 2026-09-23). */
const LOOKBACK = 512
const REPLY_REACH = 4096
const SINCE_REACH = 4096

type Entry = Readonly<{ address: Address; event: Event }>

/** User history follows a session's event line, independent of model windows and child selection. */
export class Conversation {
  readonly #world: Pick<World, "head" | "read">
  constructor(world: Pick<World, "head" | "read">) { this.#world = world }

  page(head: Address = this.#world.head, sessions: readonly WireSession[] = [], window: ConversationWindow = {}, recordings: readonly WireRecording[] = []): WireConversation {
    const reader = { get: (address: Address) => this.#world.read(address) }
    const media = new MessageMedia(this.#world)
    const returned = (event: Extract<Event, { kind: "input" }>, address: Address): readonly WirePart[] => media.returned(event.content, event.contentAddress ?? address)
    // Machine.send records instructions, an origin envelope, then the delivered
    // value. Activity shows the value, never the model's protocol instructions.
    const communicated = (event: Event): Address | undefined => {
      if (event.kind !== "input" || event.source !== "machine" || event.origin?.via !== "computation") return undefined
      const part = event.content[2]
      return part?.kind === "data" ? part.address : undefined
    }
    // The publication that opened a listed recording: a machine input on the root line whose manifest has no chunk yet.
    const opening = (event: Event): WireRecording | undefined => {
      if (event.kind !== "input" || event.source !== "machine" || event.origin?.via !== "host:recordings" || event.content.length !== 1 || event.content[0]!.kind !== "data") return undefined
      const block = this.#world.read(event.content[0]!.address)
      if (block === undefined) return undefined
      try {
        const value = decodeJson(block.data())
        if (!isJsonObject(value) || value["status"] !== "open" || value["count"] !== 0 || typeof value["id"] !== "string") return undefined
        return recordings.find(recording => recording.id === value["id"])
      } catch { return undefined }
    }
    if (window.before !== undefined && window.since !== undefined) throw new Error("a window reads before an event or since one, not both")
    const requests = new Map<string, Event>()
    const candidates = new Set<string>()
    const request = (address: Address): Event => {
      const key = address.toString()
      let held = requests.get(key)
      if (held === undefined) { held = readEvent(reader, address); requests.set(key, held) }
      return held
    }
    // A stop can leave an output instead of a return when newer input still
    // needs a turn. Its answer is visible unless the routine's result contract
    // still has to accept it. Tool-call notes remain working text.
    const uncontracted = new Map<string, boolean>()
    const outputReply = (event: Event): boolean => {
      if (event.kind !== "output" || event.source === "machine" || !event.items.some(item => item.kind === "data" || item.kind === "text" && item.text.trim() !== "") || event.items.some(item => item.kind === "invoke") || event.limit !== undefined || event.draft !== undefined) return false
      if (event.awaitInput === true) return true
      let cursor = event.predecessor
      const path: string[] = []
      let answer: boolean
      for (;;) {
        const key = cursor.toString(), known = uncontracted.get(key)
        if (known !== undefined) { answer = known; break }
        path.push(key)
        const preceding = request(cursor)
        if (preceding.kind === "origin" || preceding.kind === "context") {
          const descriptor = contextDescriptorAt(reader, preceding.target)
          answer = descriptor?.on_stop === undefined && descriptor?.returns === undefined
          break
        }
        if (preceding.kind === "frame") { answer = false; break }
        cursor = preceding.predecessor
      }
      for (const key of path) uncontracted.set(key, answer)
      return answer
    }
    // Whether an event stands in the feed: a person's or the model's words, a reply, a tool's answer to a call the
    // model made, or the launch of a session the machine lists. A result finds its call by its own request, so a
    // page cut between the two changes nothing.
    const speaks = (event: Event, address?: Address): boolean =>
      event.kind === "output" && address !== undefined && candidates.has(address.toString()) ? false :
      (event.kind === "input" || event.kind === "output" || event.kind === "return") ? event.source !== "machine" || (event.kind === "input" && (event.origin?.via === "screen" || communicated(event) !== undefined || opening(event) !== undefined))
      : event.kind === "result" ? ((held) => held.kind === "output" && held.source !== "machine")(request(event.request))
      : event.kind === "session" ? sessions.some(session => session.sessid === event.head.toString()) : false
    // The walk, newest first: the page's events until the limit, the since event or the origin; then the lookback,
    // the events the page's oldest message takes its clock from and the file versions its links name.
    let cursor: Address | undefined = head
    if (window.before !== undefined) {
      const boundary = readEvent(reader, window.before)
      if (boundary.kind === "frame") throw new Error("conversation requires a session head")
      cursor = "predecessor" in boundary ? boundary.predecessor : undefined
    }
    const page: Entry[] = []
    let counted = 0, walked = 0, met = window.since === undefined, origin = cursor === undefined
    while (cursor !== undefined) {
      if (window.limit !== undefined && counted >= window.limit) break
      const event = readEvent(reader, cursor)
      if (event.kind === "frame") throw new Error("conversation requires a session head")
      if (event.kind === "control") candidates.add(event.at.toString())
      page.push({ address: cursor, event })
      walked += 1
      if (speaks(event, cursor)) counted += 1
      const last = event.kind === "origin"
      if (last) origin = true
      if (window.since !== undefined && cursor.equals(window.since)) met = true
      cursor = last ? undefined : event.predecessor
      if (met && window.since !== undefined) break
      if (!met && walked >= (window.reach ?? SINCE_REACH)) break
    }
    // A since the line does not show within reach: the reader's memory is of another line, and it starts over.
    if (!met) return { ...this.page(head, sessions, { ...(window.limit === undefined ? {} : { limit: window.limit }) }, recordings), stale: true }
    // Beyond the page: whether anything older still speaks, so the older cursor is named only where a page waits.
    const prior: Entry[] = []
    let beyond = false, priorReply = false
    // Returned attachments belong to the next reply. A page must look through
    // its preceding work to the previous reply, even across a long tool batch.
    while (cursor !== undefined && prior.length < (priorReply ? LOOKBACK : REPLY_REACH)) {
      const event = readEvent(reader, cursor)
      if (event.kind === "frame") throw new Error("conversation requires a session head")
      if (event.kind === "control") candidates.add(event.at.toString())
      if (event.kind === "return" && event.source !== "machine" || outputReply(event)) priorReply = true
      prior.push({ address: cursor, event })
      if (speaks(event, cursor)) beyond = true
      cursor = event.kind === "origin" ? undefined : event.predecessor
    }
    if (cursor !== undefined) beyond = true
    // A timer's explicit say action is an authored message; routine returns wake a model.
    const delivered = (event: Event): Readonly<{ text: string; at?: string }> | undefined => {
      if (event.kind !== "input" || event.source !== "machine" || wakesInput(event) || event.origin?.via !== "host:timers" || event.content.length !== 1 || event.content[0]!.kind !== "data") return undefined
      const block = this.#world.read(event.content[0]!.address)
      if (block === undefined) return undefined
      try {
        const value = decodeJson(block.data())
        if (!isJsonObject(value) || value["status"] !== "fired") return undefined
        const action = value["action"]
        if (!isJsonObject(action) || action["kind"] !== "say" || typeof action["words"] !== "string" || action["words"].trim() === "") return undefined
        const at = typeof value["firedAt"] === "string" && Number.isFinite(Date.parse(value["firedAt"])) ? value["firedAt"] : undefined
        return { text: action["words"], ...(at === undefined ? {} : { at }) }
      } catch { return undefined }
    }
    const messages: (WireMessage & Readonly<{ id: string; time?: string }>)[] = []
    const owned = new Map<string, Set<string>>()
    const launches = new Set<string>()
    const attachments = new Map<string, Extract<WirePart, { kind: "data" }>>()
    let visible: Set<string> = new Set()
    const content = (parts: Content): readonly WirePart[] => parts.map(part => {
      if (part.kind === "text") return part
      visible.add(part.address.toString())
      return { ...part, address: part.address.toString() }
    })
    const value = (address: Address): readonly WirePart[] => {
      const block = this.#world.read(address)
      if (block === undefined) throw new Error(`conversation value is absent: ${address}`)
      try { return content(decodeContent(block)) } catch { /* Tool receipts can be arbitrary bytes. */ }
      const media = mediaParts(block)
      if (media.length) return media
      const text = decodeUtf8(block.data().subarray(0, 16_384), false)
      return [{ kind: "text", text: /[\u0000-\u0008\u000e-\u001f\ufffd]/.test(text)
        ? JSON.stringify({ address: `sha256:${address}`, bytes: block.data().length })
        : text + (block.data().length > 16_384 ? `\n[Read the complete value at sha256:${address}]` : "") }]
    }
    const reply = (parts: readonly WirePart[]): readonly WirePart[] => {
      if (attachments.size === 0) return parts
      for (const part of parts) if (part.kind === "data") attachments.set(part.address, { ...attachments.get(part.address), ...part })
      const files = [...attachments.values()]
      for (const part of files) { visible.add(part.address); if (part.screen !== undefined) visible.add(part.screen) }
      attachments.clear()
      return [...parts.filter(part => part.kind === "text"), ...files]
    }
    // The record has no clock of its own; each admission's observation carries the wall time the machine saw.
    // A person's message takes the admission that followed it, the machine's words the admission that made them.
    const ordered = [...prior.slice().reverse(), ...page.slice().reverse()]
    const observed = ordered.map(({ event }) => {
      if (event.kind !== "observation") return undefined
      const block = this.#world.read(event.value)
      if (block === undefined) return undefined
      try {
        const value = decodeJson(block.data())
        return isJsonObject(value) && typeof value["utc"] === "string" && Number.isFinite(Date.parse(value["utc"])) ? value["utc"] : undefined
      } catch { return undefined }
    })
    const before: (string | undefined)[] = [], after: (string | undefined)[] = []
    for (let at = 0, held: string | undefined; at < observed.length; at++) { held = observed[at] ?? held; before.push(held) }
    for (let at = observed.length - 1, held: string | undefined; at >= 0; at--) { held = observed[at] ?? held; after[at] = held }
    let at = 0, pageStart = 0
    let generation: string | undefined
    const settled = new Set<string>()
    const add = (id: Address, message: WireMessage, clock?: string): void => {
      const time = clock ?? (message.role === "user" && !("source" in message) ? after[at] ?? before[at] : before[at] ?? after[at])
      messages.push({ ...message, id: id.toString(), ...(time === undefined ? {} : { time }) })
      if (message.address !== undefined) {
        visible.add(message.address)
        for (const edge of this.#world.read(Address.parse(message.address))?.edges ?? []) visible.add(edge.toString())
      }
      owned.set(id.toString(), visible)
    }
    for (const [index, { address, event }] of ordered.entries()) {
      at = index
      if (index === prior.length) pageStart = messages.length
      visible = new Set()
      if (event.kind === "observation") generation = address.toString()
      if (generation !== undefined && (event.kind === "rejection" || event.kind === "return" || event.kind === "output" && event.source !== "machine")) settled.add(generation)
      if (event.kind === "session") {
        const session = sessions.find(session => session.sessid === event.head.toString())
        if (session && !launches.has(session.sessid)) {
          launches.add(session.sessid)
          // An entry of the feed stands at its own clock: a chip that took the last observation's instead stood in
          // yesterday after midnight, and the day's label came after it, before the first message (phone 2026-09-20).
          add(address, { role: "user", source: "machine", content: [], session }, session.began)
        }
      } else if (event.kind === "input" && event.origin?.via === "screen") {
        // Page-authored input supplies control state, never a person's chat message.
        add(address, { role: "user", source: "machine", address: (event.contentAddress ?? address).toString(), origin: event.origin, content: content(event.content) })
      } else if (event.kind === "input" && event.source === "machine") {
        const message = communicated(event)
        if (message !== undefined) {
          let text: unknown
          try { text = decodeJson(this.#world.read(message)!.data()) } catch { /* Content or media bytes. */ }
          add(address, { role: "user", source: "machine", address: message.toString(), origin: event.origin!, content: typeof text === "string" ? [{ kind: "text", text }] : value(message) })
          continue
        }
        if (event.origin?.via === RETURN_VIA) {
          // A result delivered without waking the chat is the message the person reads, with what it attached; a
          // result that woke the chat is evidence for its reply, which carries the attachments.
          const words = event.wake === false ? returnWords({ get: at => this.#world.read(at) }, event.contentAddress ?? address) : undefined
          if (words !== undefined) add(address, { role: "assistant", address: (event.contentAddress ?? address).toString(), origin: event.origin!, content: [{ kind: "text", text: words }, ...returned(event, address)] })
          else for (const part of returned(event, address)) if (part.kind === "data") attachments.set(part.address, part)
          continue
        }
        const recording = opening(event)
        const summary = recording === undefined ? delivered(event) : undefined
        if (recording !== undefined) add(address, { role: "user", source: "machine", content: [], recording }, recording.began)
        // The words alone, with the clock of their delivery: the value's edges name the source the link opens, no attachment.
        else if (summary !== undefined) add(address, { role: "assistant", content: [{ kind: "text", text: summary.text }], ...(event.origin === undefined ? {} : { origin: event.origin }) }, summary.at)
      } else if (event.kind === "input" && event.source !== "machine") add(address, { role: "user", address: (event.contentAddress ?? address).toString(),
        ...(event.inputId === undefined ? {} : { inputId: event.inputId }),
        ...(event.origin === undefined ? {} : { origin: event.origin }), ...(event.wake === undefined ? {} : { wake: event.wake }),
        content: content(event.content) })
      else if (event.kind === "output" && event.source !== "machine") {
        if (candidates.has(address.toString())) continue
        const invocations = event.items.filter(item => item.kind === "invoke").map((item, slot) => {
          const block = this.#world.read(item.tool)!
          let definition
          try { definition = decodeJson(block.data()) } catch { definition = decodeJson(block.data().subarray(4)) }
          const tool = isJsonObject(definition) && typeof definition["name"] === "string" ? definition["name"] : item.tool.toString()
          const argument = this.#world.read(item.argument)!
          let args
          try { args = decodeJson(argument.data()) } catch { args = { from: `sha256:${item.argument}` } }
          return { id: requestId(address, slot), tool, args, request: address.toString(), target: item.tool.toString(), argument: item.argument.toString() }
        })
        const parts = content(event.items.filter(item => item.kind !== "invoke"))
        const answered = outputReply(event)
        add(address, { role: "assistant", ...(answered ? {} : { working: true as const }), ...(generation === undefined ? {} : { at: generation }), address: (event.contentAddress ?? address).toString(), content: answered ? reply(parts) : parts, ...(invocations.length ? { calls: invocations } : {}) })
      } else if (event.kind === "return" && event.source !== "machine") add(address, { role: "assistant", address: event.value.toString(), content: reply(value(event.value)) })
      else if (event.kind === "result" && speaks(event)) {
        add(address, { role: "tool", call: requestId(event.request, event.slot), address: event.value.toString(), content: value(event.value) })
      }
    }
    const projected = media.project(messages)
    const shown = projected.slice(pageStart)
    const addresses = new Set<string>()
    for (const message of shown) for (const address of owned.get(message.id) ?? []) addresses.add(address)
    const older = window.since === undefined && window.limit !== undefined && !origin && beyond && shown.length > 0 ? shown[0]!.id : undefined
    return { head: head.toString(), ...(settled.size === 0 ? {} : { settled: [...settled] }), addresses: [...addresses], messages: shown, ...(older === undefined ? {} : { older }) }
  }
}

/** A recording's transcript as the feed reads it: each chunk of its manifest is one line, in sequence, with the
 * wall time its span takes on the capture's clock. The window law is the conversation's: `limit` newest chunks,
 * `before` a chunk the reader holds; the `older` cursor names the next page. The head is the manifest itself. */
export function transcriptPage(world: Pick<World, "read" | "head">, recording: WireRecording, window: Readonly<{ limit?: number; before?: Address; since?: Address }> = {},
  kept: (source: "microphone" | "system") => boolean = () => false): WireConversation {
  if (window.before !== undefined && window.since !== undefined) throw new Error("a window reads before a chunk or since one, not both")
  const value = (address: Address): Readonly<Record<string, unknown>> | undefined => {
    const block = world.read(address)
    if (block === undefined) return undefined
    try { const value = decodeJson(block.data()); return isJsonObject(value) ? value : undefined } catch { return undefined }
  }
  const manifest = value(Address.parse(recording.head))
  const began = recording.began === undefined ? undefined : Date.parse(recording.began)
  const rate = typeof manifest?.["metadata"] === "string" ? Number(value(Address.parse(String(manifest["metadata"]).replace(/^sha256:/, "")))?.["rate"] ?? 16_000) : 16_000
  const entries: (WireMessage & Readonly<{ id: string; time?: string }>)[] = []
  const addresses = new Set<string>()
  let cursor = window.before !== undefined ? (value(window.before)?.["previous"] as string | undefined) : (manifest?.["tail"] as string | undefined)
  if (window.before !== undefined && value(window.before)?.["recording"] !== recording.id) throw new Error("transcript cursor belongs to another recording")
  let met = window.since === undefined
  while (cursor !== undefined && (window.limit === undefined || entries.length < window.limit)) {
    const address = Address.parse(cursor.replace(/^sha256:/, ""))
    if (window.since !== undefined && address.equals(window.since)) met = true
    const chunk = value(address)
    if (chunk === undefined || typeof chunk["value"] !== "string") throw new Error(`recording chunk is absent: ${cursor}`)
    const contentAddress = Address.parse(chunk["value"].replace(/^sha256:/, ""))
    const content = value(contentAddress)
    addresses.add(contentAddress.toString())
    const time = began !== undefined && Number.isFinite(began) && typeof content?.["start"] === "number" ? new Date(began + content["start"] / rate * 1000).toISOString() : undefined
    const owner = content?.["owner"] as Readonly<Record<string, unknown>> | undefined
    const speaker = content?.["played"] === true ? "computer" as const
      : owner?.["label"] === "owner" || owner?.["label"] === "other" || owner?.["label"] === "unknown" ? owner["label"] as "owner" | "other" | "unknown" : undefined
    const base = { role: "user" as const, source: "machine" as const, address: contentAddress.toString(), origin: { via: "host:recordings" }, wake: false as const, id: address.toString(), ...(time === undefined ? {} : { time }) }
    if (content?.["kind"] === "gap" && typeof content["start"] === "number" && typeof content["end"] === "number") {
      entries.push({ ...base, content: [], gap: { start: content["start"], end: content["end"], reason: typeof content["reason"] === "string" ? content["reason"] : "unknown" } })
    } else {
      const text = typeof content?.["text"] === "string" ? content["text"] : JSON.stringify(content ?? null)
      const source = content?.["played"] === true ? "system" as const : "microphone" as const
      const sound = typeof content?.["start"] === "number" && typeof content["end"] === "number" && kept(source) ? { sound: { source, start: content["start"], end: content["end"] } } : {}
      entries.push({ ...base, content: [{ kind: "text", text }], ...(speaker === undefined ? {} : { speaker }), ...sound })
    }
    cursor = chunk["previous"] as string | undefined
    if (met && window.since !== undefined) break
  }
  // A since the chain does not show: the reader's memory is of another recording, and it starts over from the tail.
  if (!met) return { ...transcriptPage(world, recording, { ...(window.limit === undefined ? {} : { limit: window.limit }) }, kept), stale: true }
  const messages = entries.reverse()
  // The page's head is the machine's, the same one `/state` names, so a reader joins pages read under one head.
  return { head: world.head.toString(), messages, addresses: [...addresses], ...(window.since === undefined && cursor !== undefined && messages.length > 0 ? { older: messages[0]!.id } : {}) }
}

/** Every recording on the root line as its manifest stands at the head: the model's own and the captured ones. The
 * list is kept as the root line grows: its host values are read back only to the head already read, a manifest is
 * listed once, and the caller of a recording's session, fixed at its launch, is looked up once. A fresh reading walked
 * the whole root line, and listed every session, on every refresh (staging 2026-09-23). */
export class RecordingList {
  readonly #world: () => Pick<World, "read" | "head" | "sessionsView">
  readonly #values: RecordedValues
  /** Each recording's listing by the manifest it was read from; a manifest is immutable, so its listing is. */
  readonly #listed = new Map<string, Readonly<{ address: string; recording: WireRecording | undefined }>>()
  /** The caller of each session a recording names, where the listing of sessions showed one. */
  readonly #callers = new Map<string, string | null>()

  constructor(world: () => Pick<World, "read" | "head" | "sessionsView">) {
    this.#world = world
    this.#values = new RecordedValues({ get: (address: Address) => this.#world().read(address) } as never, "host:recordings")
  }

  at(head: Address = this.#world().head): readonly WireRecording[] {
    const listed: WireRecording[] = []
    const values = this.#values.at(head)
    for (const [id, item] of values) {
      const address = item.address.toString()
      let held = this.#listed.get(id)
      if (held?.address !== address) this.#listed.set(id, held = { address, recording: this.#recording(item.address, item.value) })
      if (held.recording !== undefined) listed.push(held.recording)
    }
    for (const id of this.#listed.keys()) if (!values.has(id)) this.#listed.delete(id)
    return listed
  }

  #recording(head: Address, manifest: Readonly<Record<string, unknown>>): WireRecording | undefined {
    if (typeof manifest["id"] !== "string" || (manifest["status"] !== "open" && manifest["status"] !== "closed") || typeof manifest["count"] !== "number") return undefined
    let metadata: Readonly<Record<string, unknown>> | undefined
    try {
      const block = typeof manifest["metadata"] === "string" ? this.#world().read(parseReference(manifest["metadata"], "recording metadata")) : undefined
      const value = block === undefined ? undefined : decodeJson(block.data())
      metadata = isJsonObject(value) ? value : undefined
    } catch { metadata = undefined }
    const caller = typeof metadata?.["session"] === "string" ? this.#caller(metadata["session"]) : undefined
    return { id: manifest["id"], head: head.toString(), status: manifest["status"], count: manifest["count"],
      ...(caller === undefined ? {} : { caller }),
      ...(typeof metadata?.["source"] === "string" ? { source: metadata["source"] } : {}),
      ...(typeof metadata?.["began"] === "string" ? { began: metadata["began"] } : {}),
      ...(typeof manifest["ended"] === "string" ? { ended: manifest["ended"] } : {}) }
  }

  #caller(session: string): string | undefined {
    if (!this.#callers.has(session)) {
      const view = this.#world().sessionsView({ ended: true }).find(held => `sha256:${held.sessid}` === session)
      this.#callers.set(session, view?.caller?.toString() ?? null)
    }
    return this.#callers.get(session) ?? undefined
  }
}

/** A recording named as the words name it: by its id, by a snapshot of its manifest, or by a short spelling of
 * either as the window spells references; nothing when the spelling names none or more than one. */
export function resolveRecording(world: Pick<World, "read">, recordings: readonly WireRecording[], spelling: string): WireRecording | undefined {
  const hex = spelling.replace(/^sha256:/, "")
  if (!/^[0-9a-f]{12,64}$/.test(hex)) return undefined
  const named = recordings.filter(recording => recording.id.replace(/^sha256:/, "").startsWith(hex) || recording.head.startsWith(hex))
  if (named.length === 1) return named[0]
  if (named.length > 1 || hex.length !== 64) return undefined
  const block = world.read(Address.parse(hex))
  if (block === undefined) return undefined
  try {
    const value = decodeJson(block.data())
    if (!isJsonObject(value) || typeof value["id"] !== "string" || typeof value["count"] !== "number") return undefined
    return recordings.find(recording => recording.id === value["id"])
  } catch { return undefined }
}
