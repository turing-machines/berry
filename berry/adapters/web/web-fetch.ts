import { decodeUtf8, encodeUtf8 } from "../../utils/utf8.ts"
import { encodeJson, type Json } from "../../utils/json.ts"
import { declaredResponseBytes } from "../../utils/http.ts"
import { convert } from "html-to-text"
import { Address } from "../../memory/address.ts"
import type { Memory } from "../../memory/memory.ts"
import { appendValue, argumentEdge, argumentObject, exactArguments, type Tool, type ToolInvocation } from "../../processor/invocation.ts"
import type { ToolDefinition } from "../../model.ts"
import { requestId } from "../../processor/record.ts"
import { reference } from "../../processor/references.ts"
import { REFERENCE_PATTERN } from "../../utils/reference-text.ts"
import type { Files } from "../../world/files.ts"

export type WebFetchOptions = Readonly<{
  files: Files
  fetch?: typeof globalThis.fetch
  timeoutMs: number
  maxBytes: number
}>

type FetchArguments = Readonly<{ url: URL; method: "GET" | "HEAD"; to?: string; replace?: Json }>

/** The bytes of a non-success body the receipt shows: enough to read an API's error, never a page. */
const BODY_HEAD = 2_048

const headers = Object.freeze({
  "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
  accept: "text/html,application/xhtml+xml,application/json,text/plain,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
})

const fetchArguments = (args: Readonly<Record<string, Json>>): FetchArguments => {
  exactArguments(args, ["url"], ["method", "to", "replace"])
  if (typeof args["url"] !== "string") throw new Error("web_fetch.url must be a string")
  let url: URL
  try { url = new URL(args["url"]) } catch { throw new Error("web_fetch.url must be an absolute URL") }
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("web_fetch permits only HTTP(S)")
  const method = args["method"] ?? "GET"
  if (method !== "GET" && method !== "HEAD") throw new Error("web_fetch.method must be GET or HEAD")
  const to = args["to"]
  if (to !== undefined && (typeof to !== "string" || to === "")) throw new Error("web_fetch.to must be a non-empty string")
  if (method === "HEAD" && to !== undefined) throw new Error("web_fetch.to requires GET")
  const replace = args["replace"]
  if (replace !== undefined && to === undefined) throw new Error("web_fetch.replace names the standing content of to; pass to")
  return Object.freeze({ url, method, ...(typeof to === "string" ? { to } : {}), ...(replace === undefined ? {} : { replace }) })
}

const cause = (error: unknown): string => {
  const text = !(error instanceof Error) ? String(error) : error.cause instanceof Error ? error.cause.message : error.message
  return text.length <= 512 ? text : `${text.slice(0, 512)}…`
}

/** A page's text carries words and addresses a reader could open, never a payload spelled as an address: a `data:`,
 * `blob:` or `javascript:` source is not printed, so an image keeps its alt text alone, or nothing when it has none,
 * and a link keeps its words. The renderer prints two attributes only, an image's src and an anchor's href (srcset,
 * <source>, inline styles and SVG never reach the text), and both pass here, inside the rendering, so every bound
 * taken on the text is taken after and the reader gets words up to it, not base64. With no rule for img an image came
 * out as `alt [src]`, the src whole: four news pages carried 70 data: URIs, 29 732 of their 100 800 characters, 51 %
 * of one page, and a task's input grew from 13 663 to 41 607 tokens in one step and rode on through three more
 * generations (phone 2026-09-20T00:22–00:25Z). The scheme is read as a browser reads it, blanks and controls dropped;
 * a tracking pixel's long query stays, being an address. */
const address = (path: string): string => /^(?:data|blob|javascript):/i.test(path.replace(/[\x00-\x20]+/g, "")) ? "" : path

const htmlText = (bytes: Uint8Array): Uint8Array => encodeUtf8(convert(decodeUtf8(bytes, false), {
  wordwrap: false,
  selectors: [
    { selector: "img", options: { pathRewrite: address } },
    { selector: "a", options: { pathRewrite: address } },
    { selector: "script", format: "skip" },
    { selector: "style", format: "skip" },
    { selector: "noscript", format: "skip" },
    { selector: "svg", format: "skip" },
    { selector: "nav", format: "skip" },
  ],
}))

/** The marks of a bot check standing before a page: the challenge pages of the common gates, by their own words. */
const CHALLENGE_MARKS = ["challenges.cloudflare.com", "cf-chl", "_cf_chl", "cf-browser-verification", "Just a moment...", "Attention Required! | Cloudflare", "captcha-delivery.com", "px-captcha", "_px_", "Please verify you are a human", "Verify you are human"]
const botChallenge = (head: string): boolean => CHALLENGE_MARKS.some(mark => head.includes(mark))

const textual = (mediaType: string): boolean => mediaType.startsWith("text/")
  || mediaType === "application/json"
  || mediaType.endsWith("+json")
  || mediaType === "application/xml"
  || mediaType.endsWith("+xml")

/** A body read to its end or to the bound, whichever comes first: past the bound the rest is left unread and the
 * first maximum bytes are returned as incomplete. */
const readUpTo = async (response: Response, maximum: number): Promise<Readonly<{ bytes: Uint8Array; complete: boolean }>> => {
  if (response.body === null) return { bytes: new Uint8Array(), complete: true }
  const reader = response.body.getReader()
  const pieces: Uint8Array[] = []
  let size = 0
  let complete = true
  for (;;) {
    const next = await reader.read()
    if (next.done) break
    pieces.push(next.value)
    size += next.value.length
    if (size > maximum) {
      await reader.cancel()
      complete = false
      break
    }
  }
  const bytes = new Uint8Array(Math.min(size, maximum))
  let at = 0
  for (const piece of pieces) {
    const room = Math.min(piece.length, bytes.length - at)
    bytes.set(piece.subarray(0, room), at)
    at += room
  }
  return { bytes, complete }
}

export class WebFetch implements Tool {
  readonly definition: ToolDefinition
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
    this.definition = {
      name: "web_fetch",
      description: `Fetch one HTTP(S) resource within ${options.timeoutMs} ms and ${options.maxBytes} bytes. HTML returns readable text with one edge to its exact bytes; other text returns exact bytes; binary returns {status, mediaType, size, exactBytes: the reference of its exact bytes}, and write_file {path, from: exactBytes} saves them. to writes exact bytes to a workspace path and returns {status, mediaType, size, path, file: the written Block's reference, the compare value for a later edit_file or replace, outcome: created, replaced, or stood when the same content already stood}; a path that already stands is replaced only when replace names the visible sha256: reference of its standing content, as write_file refuses it. HEAD and non-success responses return {status, mediaType, url when redirected, declaredSize when the response declares one, bodyHead: the first ${BODY_HEAD} bytes of a non-success body, HTML as readable text}. A page behind a bot check returns {outcome: "challenged", challenge, status}: it is read in the browser, and fetching it again, by this or another address of the same site, answers the same. A door that does not answer returns {outcome: "timeout", timeoutMs} or {outcome: "unreachable", cause}.`,
      parameters: { type: "object", required: ["url"], additionalProperties: false, properties: { url: { type: "string" }, method: { enum: ["GET", "HEAD"] }, to: { type: "string" }, replace: { type: "string", pattern: REFERENCE_PATTERN, description: "The standing content of to this fetch replaces whole: the sha256: reference read_file, write_file or a prior fetch returned for that path. Omit when nothing stands there." } } },
    }
  }

  async execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address> {
    const args = fetchArguments(argumentObject(memory, invocation.argument, this.definition))
    // The standing file: a fetch to a standing path obeys write_file's law; what can be refused before the door is
    // knocked on is, and the rest waits for the bytes, so a replay finds its own content standing and stands.
    const current = args.to === undefined ? undefined : await this.#files.read(args.to)
    if (current !== undefined && current.kind !== "file") throw new Error(`web_fetch.to writes one file and ${args.to} is a directory; name a file under it`)
    if (current === undefined && args.replace !== undefined) throw new Error(`web_fetch.replace names standing content, but nothing stands at ${args.to}; fetch without replace`)
    const standing = current === undefined ? undefined : memory.append(await current.read(), [])
    const timeout = AbortSignal.timeout(this.#timeoutMs)
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout])
    const timedOut = (): Address => memory.append(encodeJson({ outcome: "timeout", timeoutMs: this.#timeoutMs }), [])
    let response: Response
    try {
      response = await this.#fetch(args.url, { method: args.method, redirect: "follow", headers: { ...headers, "x-idempotency-key": requestId(invocation.request, invocation.slot) }, signal: combined })
    } catch (error) {
      if (signal?.aborted === true) throw error
      return timeout.aborted ? timedOut() : memory.append(encodeJson({ outcome: "unreachable", cause: cause(error) }), [])
    }
    const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "application/octet-stream"
    const responseUrl = response.url === "" ? args.url.href : response.url
    const redirected = responseUrl === args.url.href ? {} : { url: responseUrl }
    const declared = declaredResponseBytes(response)
    if (args.method === "HEAD" || !response.ok) {
      const head = args.method === "HEAD" ? undefined : (await readUpTo(response, BODY_HEAD).catch(() => undefined))?.bytes
      await response.body?.cancel().catch(() => undefined)
      const html = mediaType === "text/html" || mediaType === "application/xhtml+xml"
      // A bot check before the page is an outcome, not a body: its markup tells the reader nothing, and the road
      // around it is the browser, never another fetch (desktop 2026-09-18: a search task fetched a challenged wiki
      // eight times by different addresses before it opened the browser).
      if (head !== undefined && html && botChallenge(decodeUtf8(head, false))) return memory.append(encodeJson({ status: response.status, mediaType, ...redirected, outcome: "challenged", challenge: "bot check" }), [])
      const bodyHead = head === undefined || head.length === 0 ? undefined : html ? decodeUtf8(htmlText(head), false).trim().slice(0, BODY_HEAD) : decodeUtf8(head, false)
      return memory.append(encodeJson({ status: response.status, mediaType, ...redirected, ...(declared === undefined ? {} : { declaredSize: declared }), ...(bodyHead === undefined || bodyHead === "" ? {} : { bodyHead }) }), [])
    }
    const over = (): Error => new Error(`web_fetch: ${args.url.href} answers with more than ${this.#maxBytes} bytes${declared === undefined ? "" : ` (${declared} declared)`}; fetch it with exec (curl -o file) and read the part you need`)
    if (declared !== undefined && declared > this.#maxBytes) {
      await response.body?.cancel().catch(() => undefined)
      throw over()
    }
    let read: Awaited<ReturnType<typeof readUpTo>>
    try { read = await readUpTo(response, this.#maxBytes) } catch (error) {
      if (signal?.aborted === true) throw error
      if (!timeout.aborted) throw error
      return timedOut()
    }
    if (!read.complete) throw over()
    const bytes = read.bytes
    if (args.to !== undefined) {
      const source = memory.append(bytes, [])
      const outcome = standing === undefined ? "created" : standing.equals(source) ? "stood" : "replaced"
      if (outcome === "replaced" && args.replace === undefined) throw new Error(`web_fetch refused: ${args.to} already stands (${current!.size} bytes) and the fetched bytes differ; repeat this call with replace: "${reference(standing!)}", the reference of its standing content, or write to another path`)
      if (outcome === "replaced" && !standing!.equals(argumentEdge(memory, invocation.argument, args.replace, "web_fetch.replace"))) throw new Error(`web_fetch refused: replace does not name the standing content of ${args.to}; the standing content is "${reference(standing!)}" (${current!.size} bytes): repeat this call with replace: that reference, or read_file it first`)
      if (outcome !== "stood") await this.#files.write(args.to, Object.freeze({ kind: "file", size: bytes.length, read: () => bytes.slice() }))
      return appendValue(memory, { status: response.status, mediaType, size: bytes.length, path: args.to, file: reference(source), outcome, ...redirected }, "web_fetch receipt")
    }
    const source = memory.append(bytes, [])
    if (mediaType === "text/html" || mediaType === "application/xhtml+xml") return memory.append(htmlText(bytes), [source])
    if (textual(mediaType)) return source
    return appendValue(memory, { status: response.status, mediaType, size: bytes.length, exactBytes: reference(source), ...redirected }, "web_fetch receipt")
  }
}
