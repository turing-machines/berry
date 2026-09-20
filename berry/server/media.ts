import type { Block } from "../memory/block.ts"
import { decodeContent, readEvent, type Content } from "../processor/record.ts"
import { fileMediaType, imageType } from "../utils/media.ts"
import type { WirePart, WireMessage } from "./wire.ts"
import { Address } from "../memory/address.ts"
import { decodeJson, isJsonObject, type Json } from "../utils/json.ts"
import { Screens } from "./screen.ts"
import { publishedFiles } from "../utils/markdown.ts"

type Media = Extract<WirePart, { kind: "data" }>
type Reader = Readonly<{ read(address: Address): Block | undefined }>
const addressOf = (value: string): Address => Address.parse(value.replace(/^sha256:/, ""))
const objectOf = (block: Block | undefined): Readonly<Record<string, Json>> | undefined => {
  if (block === undefined) return undefined
  try { const value = decodeJson(block.data()); return isJsonObject(value) ? value : undefined } catch { return undefined }
}

const filePart = (block: Block, path?: string): Media => {
  const name = path?.replaceAll("\\", "/").split("/").at(-1)
  return { kind: "data", address: block.address.toString(), mediaType: fileMediaType(block.data(), name),
    bytes: block.data().length, ...(path === undefined ? {} : { path, name: name! }) }
}

/** Display references come from standing bytes, independently of the model's media window. */
export const mediaParts = (block: Block): readonly Extract<WirePart, { kind: "data" }>[] => {
  const mediaType = imageType(block.data())
  if (mediaType !== undefined) return [{ kind: "data", address: block.address.toString(), mediaType }]
  try {
    return decodeContent(block).flatMap(part => part.kind === "data"
      ? [{ ...part, address: part.address.toString() }] : [])
  } catch { return [] }
}

/** A disposable reading of observed file versions. It never reads the live workspace. */
export class MessageMedia {
  readonly #reader: Reader
  constructor(reader: Reader) { this.#reader = reader }

  /** Returning a routine preserves its published attachments without asking its caller to publish them again. */
  returned(content: Content, address: Address): readonly Media[] {
    const parts = content.map(part => part.kind === "text" ? part : { ...part, address: part.address.toString() })
    const message = this.project<WireMessage>([{ role: "assistant", address: address.toString(), content: parts }])[0]!
    // Unnamed JSON is the routine's structured result, not an attached JSON document.
    const explicit = parts.filter((part): part is Media => part.kind === "data" && (part.mediaType !== "application/json" || part.name !== undefined))
    const linked = content.flatMap(part => part.kind === "text" ? publishedFiles(part.text, message.files ?? []) : [])
    const screens: Media[] = new Screens(this.#reader).referenced(content).flatMap(screen => screen.kind === "app" ? [] : [{ kind: "data", address: screen.content, mediaType: screen.mediaType, name: screen.title, bytes: this.#reader.read(Address.parse(screen.content))!.dataSize,
      ...(screen.kind === "page" || screen.kind === "site" ? { screen: screen.address } : {}) }])
    return [...new Map([...screens, ...linked, ...explicit].map(part => [part.address, part])).values()]
  }

  #argument(id: string): Block | undefined {
    const match = /^([0-9a-f]{64}):(\d+)$/.exec(id)
    if (match === null) return undefined
    const request = this.#reader.read(Address.parse(match[1]!))
    if (request === undefined) return undefined
    const event = readEvent({ get: address => {
      const block = this.#reader.read(address)
      if (block === undefined) throw new Error(`invocation block is absent: ${address}`)
      return block
    } }, request.address)
    if (event.kind !== "output") return undefined
    const invocation = event.items.filter(item => item.kind === "invoke")[Number(match[2])]
    return invocation === undefined ? undefined : this.#reader.read(invocation.argument)
  }

  project<T extends WireMessage>(messages: readonly T[]): readonly T[] {
    const calls = new Map<string, Readonly<{ tool: string; path: string }>>()
    const files = new Map<string, Media>()
    const screens = new Screens(this.#reader)
    return messages.map(message => {
      if (message.role === "assistant") for (const call of message.calls ?? []) {
        if (!["read_file", "write_file", "edit_file"].includes(call.tool)) continue
        const args = objectOf(this.#argument(call.id))
        if (typeof args?.["path"] === "string") calls.set(call.id, { tool: call.tool, path: args["path"] })
      }
      if (message.role === "tool") {
        const call = calls.get(message.call)
        const block = this.#reader.read(addressOf(message.address))
        if (call !== undefined && block !== undefined) {
          const value = objectOf(block)
          if (call.tool === "read_file") {
            if (!(value !== undefined && Object.keys(value).length === 1 && typeof value["error"] === "string")) files.set(call.path, filePart(block, call.path))
            else files.delete(call.path)
          } else if (typeof value?.["file"] === "string") {
            const address = addressOf(value["file"])
            if (block.edges.some(edge => edge.equals(address))) {
              const file = this.#reader.read(address)
              if (file !== undefined) files.set(call.path, filePart(file, call.path))
            }
          }
        }
      }
      if (message.role !== "assistant" || message.address === undefined) return message
      const text = message.content.flatMap(part => part.kind === "text" ? [part.text] : []).join("\n")
      const media: Media[] = []
      // Candidates become attachments only when the Markdown renderer finds an actual link or file mention.
      for (const file of files.values()) if (text.includes(file.path!) || text.includes(file.name!) || text.includes(file.address.slice(0, 12))) media.push(file)
      const block = this.#reader.read(addressOf(message.address))
      for (const edge of block?.edges ?? []) {
        if (!text.includes(edge.toString().slice(0, 12)) || media.some(part => part.address === edge.toString())) continue
        const file = this.#reader.read(edge)
        if (file === undefined) continue
        // A screen descriptor selects a presentation; its JSON is not the document.
        // Explicit data parts still carry their exact bytes, including JSON files.
        try { screens.resolve(edge); continue } catch { /* Ordinary content. */ }
        media.push(filePart(file))
      }
      const published = new Map(publishedFiles(text, media).map(file => [file.address, file]))
      return media.length === 0 ? message : { ...message, files: media.map(file => {
        const name = published.get(file.address)?.name
        return name === undefined ? file : { ...file, name, mediaType: fileMediaType(this.#reader.read(addressOf(file.address))!.data(), name) }
      }) }
    })
  }
}
