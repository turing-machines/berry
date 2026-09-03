import type { Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Memory } from "../memory/memory.ts"
import { Payload } from "../memory/payload.ts"
import { INLINE_BYTES } from "../memory/quote.ts"
import type { ToolDefinition } from "../processor/port.ts"
import type { FileNode, FilePort } from "../world/files.ts"
import type { Tool } from "../world/tool.ts"
import { convert } from "html-to-text"

export type WebFetchOptions = Readonly<{
  memory: Memory
  fetch?: typeof globalThis.fetch
  timeoutMs?: number
  inlineBytes?: number
  maxBytes?: number
  /** The attached workspace, when one stands: `to` writes the fetched bytes there. */
  files?: FilePort
  /** The process registry's concealment over a fetched text: a page that
   * echoes a live endpoint or its token reads as the marker. */
  conceal?: (text: string) => string
}>

const BROWSER_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
})

/** The nearest named cause of a failed fetch: the runtime wraps ENOTFOUND
 * or ECONNREFUSED under a bare "fetch failed". */
const causeOf = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error)
  const cause = error.cause
  if (cause instanceof Error) {
    const code = (cause as { code?: unknown }).code
    return typeof code === "string" ? `${code}: ${cause.message}` : cause.message
  }
  return error.message
}

export class WebFetch implements Tool {
  readonly definition: ToolDefinition = {
    name: "web_fetch",
    description: "Fetch an HTTP resource. With to, the fetched bytes are written verbatim to that workspace file instead of entering memory — the download gesture for a checkpoint, dataset or archive; without to, an HTML page folds to text and the representation returns inline or as one typed payload. The receipt is the door's word as data whatever it was: the status, or outcome timeout when the door did not answer within the wall, or outcome unreachable with its cause when no door answered at all.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string" },
        method: { enum: ["GET", "HEAD"] },
        to: { type: "string", description: "Optional destination file path relative to the workspace; the raw response bytes are written there." },
      },
      required: ["url"],
      additionalProperties: false,
    },
  }
  readonly #memory: Memory
  readonly #fetch: typeof globalThis.fetch
  readonly #timeout: number
  readonly #inline: number
  readonly #maximum: number
  readonly #files: FilePort | undefined
  readonly #conceal: (text: string) => string

  constructor(options: WebFetchOptions) {
    this.#memory = options.memory
    this.#conceal = options.conceal ?? ((text) => text)
    this.#fetch = options.fetch ?? globalThis.fetch
    this.#timeout = options.timeoutMs ?? 30_000
    this.#inline = options.inlineBytes ?? INLINE_BYTES
    this.#maximum = options.maxBytes ?? 16 * 1024 * 1024
    this.#files = options.files
    if (!Number.isSafeInteger(this.#timeout) || this.#timeout <= 0) throw new Error("timeoutMs must be a positive integer")
    if (!Number.isSafeInteger(this.#inline) || this.#inline < 0) throw new Error("inlineBytes must be a non-negative integer")
    if (!Number.isSafeInteger(this.#maximum) || this.#maximum <= 0 || this.#inline > this.#maximum) throw new Error("maxBytes must be positive and no less than inlineBytes")
  }

  async invoke(args: Json, signal?: AbortSignal): Promise<Content> {
    if (!CanonicalCodec.isRecord(args) || typeof args["url"] !== "string") throw new Error("web_fetch.url must be a string")
    if (Object.keys(args).some((key) => !["url", "method", "to"].includes(key))) throw new Error("web_fetch has an unknown argument")
    const url = new URL(args["url"])
    if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("web_fetch only permits HTTP(S)")
    const method = args["method"] ?? "GET"
    if (method !== "GET" && method !== "HEAD") throw new Error("web_fetch.method must be GET or HEAD")
    const to = args["to"]
    if (to !== undefined && (typeof to !== "string" || to === "")) throw new Error("web_fetch.to must be a non-empty workspace path")
    if (to !== undefined && this.#files === undefined) throw new Error("web_fetch.to needs an attached workspace")
    if (to !== undefined && method === "HEAD") throw new Error("web_fetch.to needs a GET body")
    const timeout = AbortSignal.timeout(this.#timeout)
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    const started = performance.now()
    // THE DOOR THAT DID NOT ANSWER IS DATA: a timeout or an unreachable host
    // is the world's word about the door — the outcome beside the url and
    // the wait — never a tool fault, which reads as the tool's own failure
    // (THE OK BIT; a research child once read eleven such faults as its
    // own broken fetch)
    const unanswered = (error: unknown): Content => [{
      kind: "json",
      value: {
        ok: true,
        url: url.href,
        outcome: timeout.aborted ? "timeout" : "unreachable",
        ms: Math.round(performance.now() - started),
        ...(timeout.aborted ? {} : { cause: causeOf(error) }),
      },
    }]
    // THE DOOR'S OWN NAME: the request wears a browser's headers — the bare
    // runtime agent string was refused 403 by half the primary sources in
    // one research task (openai.com, gartner.com, mckinsey.com)
    let response: Response
    try {
      response = await this.#fetch(url, { method, signal: combined, redirect: "follow", headers: BROWSER_HEADERS })
    } catch (error) {
      if (signal?.aborted === true) throw error
      return unanswered(error)
    }
    const mediaType = response.headers.get("content-type")?.split(";", 1)[0] ?? "application/octet-stream"
    const responseUrl = response.url === "" ? url.href : response.url
    const declared = Number(response.headers.get("content-length"))
    if (!response.ok || method === "HEAD") {
      await response.body?.cancel()
      // the fetch happened: the status is the server's word, reported as data
      return [{
        kind: "json",
        value: {
          ok: true,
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
        let result: Awaited<ReturnType<typeof reader.read>>
        try {
          result = await reader.read()
        } catch (error) {
          if (signal?.aborted === true) throw error
          return unanswered(error)
        }
        if (result.done) break
        size += result.value.length
        if (size > this.#maximum) {
          await reader.cancel()
          throw new Error(`web_fetch response exceeds ${this.#maximum} bytes`)
        }
        pieces.push(result.value)
      }
    }
    if (typeof to === "string") {
      const node: FileNode = { kind: "file", mediaType, size, chunks: () => pieces }
      ;(this.#files as FilePort).write(to, node)
      return [{ kind: "json", value: { ok: true, status: response.status, url: responseUrl, mediaType, size, path: to } }]
    }
    if (size === 0) return [{ kind: "json", value: { ok: true, status: response.status, url: responseUrl, mediaType, size } }]

    let representationType = mediaType
    let representationSize = size
    let representationPieces: readonly Uint8Array[] = pieces
    let source: Readonly<{ sourceMediaType: string; sourceSize: number }> | undefined
    if (mediaType === "text/html" || mediaType === "application/xhtml+xml") {
      const markup = new TextDecoder("utf-8", { fatal: false }).decode(Buffer.concat(pieces))
      const text = convert(markup, {
        wordwrap: false,
        selectors: [
          { selector: "script", format: "skip" },
          { selector: "style", format: "skip" },
          { selector: "noscript", format: "skip" },
          { selector: "svg", format: "skip" },
          { selector: "nav", format: "skip" },
        ],
      })
      const bytes = new TextEncoder().encode(text)
      representationType = "text/plain"
      representationSize = bytes.length
      representationPieces = [bytes]
      source = { sourceMediaType: mediaType, sourceSize: size }
    }

    const metadata: Content = [{
      kind: "json",
      value: {
        ok: true,
        status: response.status,
        url: responseUrl,
        mediaType: representationType,
        size: representationSize,
        ...source,
      },
    }]
    if (representationSize === 0) return metadata
    // the one reading of "is this text" — the label, or the bytes where the
    // label claims nothing — so the inline copy, the quote and a page of
    // the stored value can never disagree about one fetched body
    if (Payload.readsAsText(representationType, () => representationPieces)) {
      const text = new TextDecoder("utf-8", { fatal: false }).decode(Buffer.concat(representationPieces))
      const shown = this.#conceal(text)
      if (shown !== text) representationPieces = [new TextEncoder().encode(shown)]
      if (representationSize <= this.#inline) return [...metadata, { kind: "text", text: shown }]
    }
    const payload = await Payload.write(this.#memory, representationPieces, representationType, "world")
    // a text representation past the inline bound is quoted: it reads in
    // place under its address; any other representation is named
    return [...metadata, payload.isText() ? { kind: "quote", block: payload.descriptor } : { kind: "block", block: payload.descriptor }]
  }

}
