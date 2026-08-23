import type { Json } from "../tape/hash.ts"
import { textOfBytes } from "../tape/hash.ts"
import { idOf } from "../tape/block.ts"
import type { BlobStore } from "../tape/blob-store.ts"
import { descriptorOf } from "../tape/blob-store.ts"
import type { Handler, ToolDefinition } from "../processor/tools.ts"
import { isTextual } from "../processor/compile.ts"
import { faultOf, messageOf, operandOf } from "../processor/tools.ts"
import { logOf } from "../infra/log.ts"

const log = logOf("wire")

/** The payload's words, if it IS words: the tape's strict UTF-8 decode, or nothing. */
const textOr = (bytes: Uint8Array): string | undefined => {
  try {
    return textOfBytes(bytes)
  } catch {
    return undefined
  }
}

/** The readable head of a payload: its first characters, decoded leniently. */
const clipChars = (bytes: Uint8Array, chars: number): string => new TextDecoder().decode(bytes.subarray(0, chars * 4)).slice(0, chars)

/** THE WORDS OF A PAGE: an HTML page's text with its markup taken off —
 * scripts, styles, comments and tags gone, block ends as line breaks, the
 * common entities decoded, whitespace folded. A deterministic reading
 * aid for the model's eyes; the page's OWN bytes stand beside it as the
 * descriptor for a program to take whole. Any other textual type is its
 * words already. */
const wordsOf = (text: string, mediaType: string): string =>
  /html/.test(mediaType.split(";")[0] ?? "")
    ? text
        .replace(/<(script|style|noscript|template)[\s\S]*?<\/\1>/gi, " ")
        .replace(/<!--[\s\S]*?-->/g, " ")
        .replace(/<\/(p|div|li|ul|ol|h[1-6]|tr|td|th|section|article|header|footer|blockquote|pre|table|dd|dt)>/gi, "\n")
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#39;|&apos;/g, "'")
        .replace(/[ \t]+/g, " ")
        .replace(/\s*\n\s*/g, "\n")
        .trim()
    : text

/**
 * The URL fetch adapter: one GET as a user tool. The answer is the fact
 * (url, status, media type, size), the page's WORDS for the model's eyes
 * (an HTML page with its markup taken off, within the inline ceiling;
 * past it, the readable first characters as `head`), and the page's OWN
 * bytes — always — as a descriptor on the leaf store, the media type the
 * SERVER declared (content-type — a declaration, never a sniff), named in
 * the result by a block part (the descriptor stands before the pair that
 * names it): a program takes the bytes whole, the model reads the words.
 * A non-2xx status is a FACT beside its body, never a fault — the model
 * judges; only a wire that refused or outlived the budget faults.
 */
/** The tool's wire, resident with its handler — control rides the
 * code, never the partition (the workspace is content, writable by programs). */
export const WEB_FETCH_TOOL: ToolDefinition = {
  "name": "web-fetch",
  "description": "Fetch one URL with a GET. The result is { url, status, mediaType, size } followed by the page's WORDS (an HTML page with its markup taken off; a long page in slices — load the result with `from` to read on; a very long one gives `head`, its first characters) and the address of the page's own bytes stored on the tape (load that address for the raw page). The final url reflects redirects; a non-2xx status is a fact beside its body, never a fault. Use web-search to find pages, web-fetch to read one.",
  "parameters": {
    "type": "object",
    "properties": {
      "url": {
        "type": "string",
        "description": "an absolute http(s) URL"
      }
    },
    "required": [
      "url"
    ]
  }
}

export const webFetch = (
  deps: Readonly<{ bytes: BlobStore; inlineLimit: number; budgetMs?: number; fetcher?: typeof globalThis.fetch }>,
): Handler => {
  const fetcher = deps.fetcher ?? globalThis.fetch
  const budgetMs = deps.budgetMs ?? 30_000
  return async ({ args }) => {
    const written = operandOf(args, "url")
    if (written === undefined) {
      return faultOf("url_missing", { expected: 'web-fetch { url: "https://…" } — one GET, the page\'s own bytes back' })
    }
    let url: URL
    try {
      url = new URL(written)
    } catch {
      return faultOf("url_invalid", { observed: written.slice(0, 120), expected: "an absolute URL" })
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return faultOf("url_unsupported", {
        observed: url.protocol,
        expected: "http: or https: — any other scheme is a program's business (run)",
      })
    }
    const started = Date.now()
    let payload: Uint8Array
    let response: Response
    try {
      response = await fetcher(url, { signal: AbortSignal.timeout(budgetMs), redirect: "follow", headers: { "user-agent": "berry/1" } })
      payload = new Uint8Array(await response.arrayBuffer())
    } catch (error) {
      log.fault("fetch_failed", { url: url.href.slice(0, 120), ms: Date.now() - started })
      return faultOf("fetch_failed", {
        observed: messageOf(error).slice(0, 200),
        hint: "the wire refused or the fetch outlived its budget; check the address or retry",
      })
    }
    const mediaType = response.headers.get("content-type") ?? "application/octet-stream"
    log.info("fetch", { url: url.href.slice(0, 120), status: response.status, ms: Date.now() - started, size: payload.length })
    const fact: { [key: string]: Json } = {
      url: response.url === "" ? url.href : response.url, // redirects commit on the final address
      status: response.status,
      mediaType,
      size: payload.length,
    }
    if (payload.length === 0) return { content: [{ kind: "json", value: fact }] }
    // the page's own bytes: the descriptor stands before the pair, named in the pair by address (a block part)
    const descriptor = await descriptorOf(deps.bytes, [payload], mediaType, "world")
    const named = { kind: "block" as const, block: idOf(descriptor) }
    // the words for the model's eyes: declared text that decodes as UTF-8 (a non-UTF-8 charset reads only as bytes)
    const text = isTextual(mediaType) ? textOr(payload) : undefined
    const words = text === undefined ? undefined : wordsOf(text, mediaType)
    if (words !== undefined && words.length <= deps.inlineLimit) return { content: [{ kind: "json", value: fact }, { kind: "text", text: words }, named], appends: [descriptor] }
    return {
      content: [{ kind: "json", value: { ...fact, head: words === undefined ? clipChars(payload, 400) : words.slice(0, 400) } }, named],
      appends: [descriptor],
    }
  }
}
