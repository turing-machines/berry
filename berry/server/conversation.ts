import type { World } from "../world/world.ts"
import { Address } from "../memory/address.ts"
import { decodeContent, readEvent, requestId, type Content, type Event } from "../processor/record.ts"
import { decodeJson, isJsonObject } from "../utils/json.ts"
import { decodeUtf8 } from "../utils/utf8.ts"
import { MessageMedia, mediaParts } from "./media.ts"
import type { WireConversation, WireMessage, WirePart, WireSession } from "./wire.ts"

/** User history follows a session's event line, independent of model windows and child selection. */
export class Conversation {
  readonly #world: Pick<World, "head" | "read">
  constructor(world: Pick<World, "head" | "read">) { this.#world = world }

  page(head: Address = this.#world.head, sessions: readonly WireSession[] = []): WireConversation {
    const reader = { get: (address: Address) => this.#world.read(address) }
    const entries: { address: Address; event: Event }[] = []
    let cursor = head
    for (;;) {
      const event = readEvent(reader, cursor)
      entries.push({ address: cursor, event })
      if (event.kind === "origin") break
      if (event.kind === "frame") throw new Error("conversation requires a session head")
      cursor = event.predecessor
    }
    const calls = new Map<string, string>()
    const messages: (WireMessage & Readonly<{ id: string; time?: string }>)[] = []
    const addresses = new Set<string>()
    const launches = new Set<string>()
    const content = (parts: Content): readonly WirePart[] => parts.map(part => {
      if (part.kind === "text") return part
      addresses.add(part.address.toString())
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
    const ordered = entries.slice().reverse()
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
    let at = 0
    const add = (id: Address, message: WireMessage): void => {
      const time = message.role === "user" && !("source" in message) ? after[at] ?? before[at] : before[at] ?? after[at]
      messages.push({ ...message, id: id.toString(), ...(time === undefined ? {} : { time }) })
      if (message.address !== undefined) {
        addresses.add(message.address)
        for (const edge of this.#world.read(Address.parse(message.address))?.edges ?? []) addresses.add(edge.toString())
      }
    }
    for (const [index, { address, event }] of ordered.entries()) {
      at = index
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
          const id = requestId(address, slot)
          calls.set(id, tool)
          const argument = this.#world.read(item.argument)!
          let args
          try { args = decodeJson(argument.data()) } catch { args = { from: `sha256:${item.argument}` } }
          return { id, tool, args, request: address.toString(), target: item.tool.toString(), argument: item.argument.toString() }
        })
        add(address, { role: "assistant", address: (event.contentAddress ?? address).toString(), content: content(event.items.filter(item => item.kind !== "invoke")), ...(invocations.length ? { calls: invocations } : {}) })
      } else if (event.kind === "return" && event.source !== "machine") add(address, { role: "assistant", address: event.value.toString(), content: value(event.value) })
      else if (event.kind === "result" && calls.has(requestId(event.request, event.slot))) {
        add(address, { role: "tool", call: requestId(event.request, event.slot), address: event.value.toString(), content: value(event.value) })
      }
    }
    return { head: head.toString(), addresses: [...addresses], messages: new MessageMedia(this.#world).project(messages) }
  }
}
