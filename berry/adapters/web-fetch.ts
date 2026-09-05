import { convert } from "html-to-text"
import { Address } from "../memory/address.ts"
import type { Block } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeArgument, encodeArgument, exactArguments, type Tool, type ToolInvocation } from "../processor/invocation.ts"
import { encodeJson, type Json } from "../processor/json.ts"
import type { Context, ToolDefinition } from "../processor/model.ts"
import { requestId } from "../processor/record.ts"
import type { Files } from "../world/files.ts"
import { declaredResponseBytes, readResponseBytes } from "./http-response.ts"

export type WebFetchOptions = Readonly<{
  files: Files
  fetch?: typeof globalThis.fetch
  timeoutMs: number
  maxBytes: number
}>

type FetchArguments = Readonly<{ url: URL; method: "GET" | "HEAD"; to?: string }>

const headers = Object.freeze({
  "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
  accept: "text/html,application/xhtml+xml,application/json,text/plain,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
})

const fetchArguments = (args: Readonly<Record<string, Json>>): FetchArguments => {
  exactArguments(args, ["url"], ["method", "to"])
  if (typeof args["url"] !== "string") throw new Error("web_fetch.url must be a string")
  let url: URL
  try { url = new URL(args["url"]) } catch { throw new Error("web_fetch.url must be an absolute URL") }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("web_fetch permits only HTTP(S)")
  const method = args["method"] ?? "GET"
  if (method !== "GET" && method !== "HEAD") throw new Error("web_fetch.method must be GET or HEAD")
  const to = args["to"]
  if (to !== undefined && (typeof to !== "string" || to === "")) throw new Error("web_fetch.to must be a non-empty string")
  if (method === "HEAD" && to !== undefined) throw new Error("web_fetch.to requires GET")
  return Object.freeze({ url, method, ...(typeof to === "string" ? { to } : {}) })
}

const cause = (error: unknown): string => {
  const text = !(error instanceof Error) ? String(error) : error.cause instanceof Error ? error.cause.message : error.message
  return text.length <= 512 ? text : `${text.slice(0, 512)}…`
}

const htmlText = (bytes: Uint8Array): Uint8Array => new TextEncoder().encode(convert(new TextDecoder("utf-8").decode(bytes), {
  wordwrap: false,
  selectors: [
    { selector: "script", format: "skip" },
    { selector: "style", format: "skip" },
    { selector: "noscript", format: "skip" },
    { selector: "svg", format: "skip" },
    { selector: "nav", format: "skip" },
  ],
}))

const textual = (mediaType: string): boolean => mediaType.startsWith("text/")
  || mediaType === "application/json"
  || mediaType.endsWith("+json")
  || mediaType === "application/xml"
  || mediaType.endsWith("+xml")

export class WebFetch implements Tool {
  readonly definition: ToolDefinition = {
    name: "web_fetch",
    description: "Fetch one HTTP(S) resource. HTML returns readable text with one edge to its exact bytes; other text returns exact bytes; binary returns metadata with one edge to exact bytes. to writes exact bytes and returns a compact receipt. HEAD and non-success responses return JSON observations.",
    parameters: { type: "object", required: ["url"], additionalProperties: false, properties: { url: { type: "string" }, method: { enum: ["GET", "HEAD"] }, to: { type: "string" } } },
  }
  readonly #files: Files
  readonly #fetch: typeof globalThis.fetch
  readonly #timeoutMs: number
  readonly #maxBytes: number

  constructor(options: WebFetchOptions) {
    if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0) throw new Error("web_fetch timeout must be a positive integer")
    if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0) throw new Error("web_fetch byte limit must be a positive integer")
    this.#files = options.files
    this.#fetch = options.fetch ?? globalThis.fetch
    this.#timeoutMs = options.timeoutMs
    this.#maxBytes = options.maxBytes
  }

  encode(memory: Memory, _context: Context, args: Readonly<Record<string, Json>>): Address {
    fetchArguments(args)
    return encodeArgument(memory, args)
  }

  project(argument: Block): Readonly<Record<string, Json>> {
    const args = decodeArgument(argument, "web_fetch")
    fetchArguments(args)
    return args
  }

  async execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    const argument = memory.get(invocation.argument)
    if (argument === undefined) throw new Error("web_fetch argument does not stand")
    const args = fetchArguments(decodeArgument(argument, "web_fetch"))
    const timeout = AbortSignal.timeout(this.#timeoutMs)
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    let response: Response
    try {
      response = await this.#fetch(args.url, { method: args.method, redirect: "follow", headers: { ...headers, "x-idempotency-key": requestId(invocation.request, invocation.slot) }, signal: combined })
    } catch (error) {
      if (signal?.aborted === true) throw error
      return memory.append(encodeJson({ outcome: timeout.aborted ? "timeout" : "unreachable", ...(timeout.aborted ? {} : { cause: cause(error) }) }), [])
    }
    const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "application/octet-stream"
    const responseUrl = response.url === "" ? args.url.href : response.url
    const declared = declaredResponseBytes(response)
    if (args.method === "HEAD" || !response.ok) {
      await response.body?.cancel()
      return memory.append(encodeJson({ status: response.status, mediaType, ...(responseUrl === args.url.href ? {} : { url: responseUrl }), ...(declared === undefined ? {} : { size: declared }) }), [])
    }
    let bytes: Uint8Array
    try { bytes = await readResponseBytes(response, this.#maxBytes) } catch (error) {
      if (signal?.aborted === true) throw error
      if (!timeout.aborted) throw error
      return memory.append(encodeJson({ outcome: "timeout" }), [])
    }
    if (args.to !== undefined) {
      this.#files.write(args.to, Object.freeze({ kind: "file", size: bytes.length, read: () => bytes.slice() }))
      return memory.append(encodeJson({ status: response.status, mediaType, size: bytes.length, path: args.to, ...(responseUrl === args.url.href ? {} : { url: responseUrl }) }), [])
    }
    if (mediaType === "text/html" || mediaType === "application/xhtml+xml") {
      const source = memory.append(bytes, [])
      return memory.append(htmlText(bytes), [source])
    }
    if (textual(mediaType)) return memory.append(bytes, [])
    const source = memory.append(bytes, [])
    return memory.append(encodeJson({ status: response.status, mediaType, size: bytes.length, ...(responseUrl === args.url.href ? {} : { url: responseUrl }) }), [source])
  }
}
