import { decodeUtf8, encodeUtf8 } from "../../utils/utf8.ts"
import { encodeJson, isJsonObject, type Json } from "../../utils/json.ts"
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
import { secretHandles, useOf, type Secrets } from "../../world/secrets.ts"

export type WebFetchOptions = Readonly<{
  files: Files
  fetch?: typeof globalThis.fetch
  timeoutMs: number
  maxBytes: number
  /** The machine's keys: a header's {secret:NAME} is put in here, for the request's origin alone. */
  secrets?: Pick<Secrets, "substitute">
}>

type FetchArguments = Readonly<{ url: URL; method: "GET" | "HEAD"; to?: string; replace?: Json; headers?: Readonly<Record<string, string>> }>

/** A header the caller may set: a token's characters as HTTP names them, never one the fetch owns. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,64}$/
const OWNED_HEADERS = new Set(["host", "content-length", "transfer-encoding", "connection", "x-idempotency-key"])
/** The hops a fetch that carries a key follows itself, each checked for its origin. */
const REDIRECTS = 10

/** The bytes of a non-success body the receipt shows: enough to read an API's error, never a page. */
const BODY_HEAD = 2_048

const headers = Object.freeze({
  "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
  accept: "text/html,application/xhtml+xml,application/json,text/plain,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
})

const fetchArguments = (args: Readonly<Record<string, Json>>): FetchArguments => {
  exactArguments(args, ["url"], ["method", "to", "replace", "headers"])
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
  const given = args["headers"]
  if (given !== undefined && (!isJsonObject(given) || Object.values(given).some(value => typeof value !== "string"))) throw new Error("web_fetch.headers must be a map of header names to string values")
  for (const [name, value] of Object.entries(given ?? {})) {
    if (!HEADER_NAME.test(name) || OWNED_HEADERS.has(name.toLowerCase())) throw new Error(`web_fetch.headers: ${JSON.stringify(name)} is not a header this call may set`)
    if (/[\r\n\0]/.test(value as string)) throw new Error(`web_fetch.headers.${name}: a header value is one line`)
  }
  return Object.freeze({ url, method, ...(typeof to === "string" ? { to } : {}), ...(replace === undefined ? {} : { replace }), ...(given === undefined ? {} : { headers: given as Readonly<Record<string, string>> }) })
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
  readonly #secrets: Pick<Secrets, "substitute"> | undefined

  constructor(options: WebFetchOptions) {
    if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs <= 0) throw new Error("web_fetch timeout must be a positive integer")
    if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0) throw new Error("web_fetch byte limit must be a positive integer")
    this.#files = options.files
    this.#fetch = options.fetch ?? globalThis.fetch
    this.#timeoutMs = options.timeoutMs
    this.#maxBytes = options.maxBytes
    this.#secrets = options.secrets
    this.definition = {
      name: "web_fetch",
      description: `Fetch one HTTP(S) resource within ${options.timeoutMs} ms and ${options.maxBytes} bytes. HTML returns readable text with one edge to its exact bytes; other text returns exact bytes; binary returns {status, mediaType, size, exactBytes: the reference of its exact bytes}, and write_file {path, from: exactBytes} saves them. to writes exact bytes to a workspace path and returns {status, mediaType, size, path, file: the written Block's reference, the compare value for a later edit_file or replace, outcome: created, replaced, or stood when the same content already stood}; a path that already stands is replaced only when replace names the visible sha256: reference of its standing content, as write_file refuses it. HEAD and non-success responses return {status, mediaType, url when redirected, declaredSize when the response declares one, bodyHead: the first ${BODY_HEAD} bytes of a non-success body, HTML as readable text}. A page behind a bot check returns {outcome: "challenged", challenge, status}: it is read in the browser, and fetching it again, by this or another address of the same site, answers the same. A door that does not answer returns {outcome: "timeout", timeoutMs} or {outcome: "unreachable", cause}. headers adds request headers; a key an API needs is named by its handle, never written: {"Authorization": "Bearer {secret:GITHUB_TOKEN}"}. The machine puts the value in for the request's origin alone, when the person allowed that key there in Settings → Keys, and a redirect to another origin drops such headers; a key missing or not allowed is refused by name before any request. Never ask the person to paste a key.`,
      parameters: { type: "object", required: ["url"], additionalProperties: false, properties: { url: { type: "string" }, method: { enum: ["GET", "HEAD"] }, to: { type: "string" }, headers: { type: "object", additionalProperties: { type: "string" }, description: "Request headers; a value names a key by {secret:NAME}, alone or inside it" }, replace: { type: "string", pattern: REFERENCE_PATTERN, description: "The standing content of to this fetch replaces whole: the sha256: reference read_file, write_file or a prior fetch returned for that path. Omit when nothing stands there." } } },
    }
  }

  /** A request that carries a key follows its redirects itself, hop by hop: a hop to another origin goes without the
   * headers that held a key, so a key is never forwarded where the person did not allow it. Without one, the platform
   * follows them. */
  async #request(args: FetchArguments, sent: Readonly<Record<string, string>>, keyed: ReadonlySet<string>, signal: AbortSignal): Promise<Readonly<{ response: Response; url: string }>> {
    if (keyed.size === 0) {
      const response = await this.#fetch(args.url, { method: args.method, redirect: "follow", headers: sent, signal })
      return { response, url: response.url === "" ? args.url.href : response.url }
    }
    const origin = useOf(args.url.href)
    let url = args.url
    let carried = sent
    for (let hop = 0; ; hop++) {
      const response = await this.#fetch(url, { method: args.method, redirect: "manual", headers: carried, signal })
      const location = response.headers.get("location")
      if (response.status < 300 || response.status > 399 || location === null) return { response, url: url.href }
      if (hop === REDIRECTS) { await response.body?.cancel().catch(() => undefined); throw new Error(`web_fetch: more than ${REDIRECTS} redirects from ${args.url.href}`) }
      await response.body?.cancel().catch(() => undefined)
      url = new URL(location, url)
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("web_fetch permits only HTTP(S)")
      if (useOf(url.href) !== origin) carried = Object.fromEntries(Object.entries(carried).filter(([name]) => !keyed.has(name)))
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
    // A key is put in after the call's words were recorded, for this origin alone, and before any request: a key the
    // person did not allow here is refused with no byte sent (Stan staging trace 2026-09-23: with no road for a key,
    // the chat told the person to paste it into the chat or `store` it, where the record would keep it for good).
    // Header names are case-blind: the caller's replace the fetch's defaults of the same name, never ride beside them.
    const given = Object.fromEntries(Object.entries(args.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value] as const))
    const keyed = new Set(Object.entries(given).filter(([, value]) => secretHandles(value).length > 0).map(([name]) => name))
    if (keyed.size > 0 && this.#secrets === undefined) throw new Error("web_fetch.headers: this machine holds no keys, so {secret:…} names nothing here; the person adds keys in Settings → Keys")
    const origin = useOf(args.url.href)
    const own = Object.fromEntries(await Promise.all(Object.entries(given).map(async ([name, value]) => [name, keyed.has(name) ? await this.#secrets!.substitute(value, origin) : value] as const)))
    let response: Response, responseUrl: string
    try {
      ({ response, url: responseUrl } = await this.#request(args, { ...headers, ...own, "x-idempotency-key": requestId(invocation.request, invocation.slot) }, keyed, combined))
    } catch (error) {
      if (signal?.aborted === true) throw error
      return timeout.aborted ? timedOut() : memory.append(encodeJson({ outcome: "unreachable", cause: cause(error) }), [])
    }
    const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() ?? "application/octet-stream"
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
