import type { World } from "../world/world.ts"
import { Address } from "../memory/address.ts"
import { decodeContent, readEvent, requestId, type Content, type Event } from "../processor/record.ts"
import { decodeJson, isJsonObject } from "../utils/json.ts"
import { decodeUtf8 } from "../utils/utf8.ts"
import { MessageMedia, mediaParts } from "./media.ts"
import type { WireConversation, WireMessage, WirePart, WireSession } from "./wire.ts"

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
 * page's links name, which were observed before it. */
const LOOKBACK = 512
const SINCE_REACH = 4096

type Entry = Readonly<{ address: Address; event: Event }>

/** User history follows a session's event line, independent of model windows and child selection. */
export class Conversation {
  readonly #world: Pick<World, "head" | "read">
  constructor(world: Pick<World, "head" | "read">) { this.#world = world }

  page(head: Address = this.#world.head, sessions: readonly WireSession[] = [], window: ConversationWindow = {}): WireConversation {
    const reader = { get: (address: Address) => this.#world.read(address) }
    if (window.before !== undefined && window.since !== undefined) throw new Error("a window reads before an event or since one, not both")
    const requests = new Map<string, Event>()
    const request = (address: Address): Event => {
      const key = address.toString()
      let held = requests.get(key)
      if (held === undefined) { held = readEvent(reader, address); requests.set(key, held) }
      return held
    }
    // Whether an event stands in the feed: a person's or the model's words, a reply, a tool's answer to a call the
    // model made, or the launch of a session the machine lists. A result finds its call by its own request, so a
    // page cut between the two changes nothing.
    const speaks = (event: Event): boolean =>
      (event.kind === "input" || event.kind === "output" || event.kind === "return") ? event.source !== "machine"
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
      page.push({ address: cursor, event })
      walked += 1
      if (speaks(event)) counted += 1
      const last = event.kind === "origin"
      if (last) origin = true
      if (window.since !== undefined && cursor.equals(window.since)) met = true
      cursor = last ? undefined : event.predecessor
      if (met && window.since !== undefined) break
      if (!met && walked >= (window.reach ?? SINCE_REACH)) break
    }
    // A since the line does not show within reach: the reader's memory is of another line, and it starts over.
    if (!met) return { ...this.page(head, sessions, { ...(window.limit === undefined ? {} : { limit: window.limit }) }), stale: true }
    // Beyond the page: whether anything older still speaks, so the older cursor is named only where a page waits.
    const prior: Entry[] = []
    let beyond = false
    while (cursor !== undefined && prior.length < LOOKBACK) {
      const event = readEvent(reader, cursor)
      if (event.kind === "frame") throw new Error("conversation requires a session head")
      prior.push({ address: cursor, event })
      if (speaks(event)) beyond = true
      cursor = event.kind === "origin" ? undefined : event.predecessor
    }
    if (cursor !== undefined) beyond = true
    const messages: (WireMessage & Readonly<{ id: string; time?: string }>)[] = []
    const owned = new Map<string, Set<string>>()
    const launches = new Set<string>()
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
    const add = (id: Address, message: WireMessage): void => {
      const time = message.role === "user" && !("source" in message) ? after[at] ?? before[at] : before[at] ?? after[at]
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
      if (event.kind === "session") {
        const session = sessions.find(session => session.sessid === event.head.toString())
        if (session && !launches.has(session.sessid)) {
          launches.add(session.sessid)
          add(address, { role: "user", source: "machine", content: [], session })
        }
      } else if (event.kind === "input" && event.source !== "machine") add(address, { role: "user", address: (event.contentAddress ?? address).toString(),
        ...(event.origin === undefined ? {} : { origin: event.origin }), ...(event.wake === undefined ? {} : { wake: event.wake }),
        content: content(event.content) })
      else if (event.kind === "output" && event.source !== "machine") {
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
        add(address, { role: "assistant", address: (event.contentAddress ?? address).toString(), content: content(event.items.filter(item => item.kind !== "invoke")), ...(invocations.length ? { calls: invocations } : {}) })
      } else if (event.kind === "return" && event.source !== "machine") add(address, { role: "assistant", address: event.value.toString(), content: value(event.value) })
      else if (event.kind === "result" && speaks(event)) {
        add(address, { role: "tool", call: requestId(event.request, event.slot), address: event.value.toString(), content: value(event.value) })
      }
    }
    const projected = new MessageMedia(this.#world).project(messages)
    const shown = projected.slice(pageStart)
    const addresses = new Set<string>()
    for (const message of shown) for (const address of owned.get(message.id) ?? []) addresses.add(address)
    const older = window.since === undefined && window.limit !== undefined && !origin && beyond && shown.length > 0 ? shown[0]!.id : undefined
    return { head: head.toString(), addresses: [...addresses], messages: shown, ...(older === undefined ? {} : { older }) }
  }
}
