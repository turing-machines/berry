import type { Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"
import type { ToolDefinition } from "../processor/compile.ts"
import type { Tool } from "../world/tool.ts"

export type WebFetchOptions = Readonly<{
  memory: Memory
  fetch?: typeof globalThis.fetch
  timeoutMs?: number
  inlineBytes?: number
  maxBytes?: number
}>

export class WebFetch implements Tool {
  readonly definition: ToolDefinition = {
    name: "web_fetch",
    description: "Fetch an HTTP resource.",
    parameters: {
      type: "object",
      properties: { url: { type: "string" }, method: { enum: ["GET", "HEAD"] } },
      required: ["url"],
      additionalProperties: false,
    },
  }
  readonly #memory: Memory
  readonly #fetch: typeof globalThis.fetch
  readonly #timeout: number
  readonly #inline: number
  readonly #maximum: number
  readonly #json = new CanonicalCodec()

  constructor(options: WebFetchOptions) {
    this.#memory = options.memory
    this.#fetch = options.fetch ?? globalThis.fetch
    this.#timeout = options.timeoutMs ?? 30_000
    this.#inline = options.inlineBytes ?? 64_000
    this.#maximum = options.maxBytes ?? 16 * 1024 * 1024
    if (!Number.isSafeInteger(this.#timeout) || this.#timeout <= 0) throw new Error("timeoutMs must be a positive integer")
    if (!Number.isSafeInteger(this.#inline) || this.#inline < 0) throw new Error("inlineBytes must be a non-negative integer")
    if (!Number.isSafeInteger(this.#maximum) || this.#maximum <= 0 || this.#inline > this.#maximum) throw new Error("maxBytes must be positive and no less than inlineBytes")
  }

  async invoke(args: Json, signal?: AbortSignal): Promise<Content> {
    if (!this.#json.isRecord(args) || typeof args["url"] !== "string") throw new Error("web_fetch.url must be a string")
    if (Object.keys(args).some((key) => !["url", "method"].includes(key))) throw new Error("web_fetch has an unknown argument")
    const url = new URL(args["url"])
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("web_fetch only permits HTTP(S)")
    const method = args["method"] ?? "GET"
    if (method !== "GET" && method !== "HEAD") throw new Error("web_fetch.method must be GET or HEAD")
    const timeout = AbortSignal.timeout(this.#timeout)
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    const response = await this.#fetch(url, { method, signal: combined, redirect: "follow" })
    const mediaType = response.headers.get("content-type")?.split(";", 1)[0] ?? "application/octet-stream"
    const responseUrl = response.url === "" ? url.href : response.url
    const declared = Number(response.headers.get("content-length"))
    if (!response.ok || method === "HEAD") {
      await response.body?.cancel()
      return [{
        kind: "json",
        value: {
          ok: response.ok,
          status: response.status,
          url: responseUrl,
          mediaType,
          size: Number.isSafeInteger(declared) && declared >= 0 ? declared : 0,
        },
      }]
    }
    const pieces: Uint8Array[] = []
    let size = 0
    if (response.body !== null) {
      const reader = response.body.getReader()
      for (;;) {
        const result = await reader.read()
        if (result.done) break
        size += result.value.length
        if (size > this.#maximum) {
          await reader.cancel()
          throw new Error(`web_fetch response exceeds ${this.#maximum} bytes`)
        }
        pieces.push(result.value)
      }
    }
    const metadata: Content = [{ kind: "json", value: { ok: true, status: response.status, url: responseUrl, mediaType, size } }]
    if (size === 0) return metadata
    if ((mediaType.startsWith("text/") || mediaType === "application/json") && size <= this.#inline) {
      const bytes = new Uint8Array(size)
      let at = 0
      for (const piece of pieces) {
        bytes.set(piece, at)
        at += piece.length
      }
      return [...metadata, { kind: "text", text: new TextDecoder("utf-8", { fatal: false }).decode(bytes) }]
    }
    const payload = await Payload.write(this.#memory, pieces, mediaType, "world")
    return [...metadata, { kind: "block", block: payload.descriptor }]
  }
}
