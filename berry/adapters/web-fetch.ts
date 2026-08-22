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

/**
 * The URL fetch adapter: one GET as a user tool. The answer is the
 * page's OWN bytes — no extraction, no rendering: refinement is a
 * program's business (run). A declared-textual body within the inline
 * ceiling is context material; anything larger, binary, or not UTF-8
 * rides the leaf store, the descriptor wearing the media type the SERVER
 * declared (content-type — a declaration, never a sniff), named in the
 * result by a block part (the descriptor stands before the pair that names it).
 * A non-2xx status is a FACT beside its body, never a fault — the model
 * judges; only a wire that refused or outlived the budget faults.
 */
/** The tool's wire, resident with its handler — control rides the
 * code, never the partition (the workspace is content, writable by programs). */
export const WEB_FETCH_TOOL: ToolDefinition = {
  "name": "web-fetch",
  "description": "Fetch one URL with a GET and return the page's OWN bytes — no extraction, no rendering. The result is { url, status, mediaType, size, … }: a textual body within the inline ceiling follows as the page's text (a long one in slices — load the result with `from` to read on); anything larger or binary is stored on the tape and the result carries its handle beside `head`, the readable first characters (load the handle to read it). The final url reflects redirects; a non-2xx status is a fact beside its body, never a fault. Use web-search to find pages, web-fetch to read one.",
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
    if (isTextual(mediaType) && payload.length <= deps.inlineLimit) {
      // declared text in a non-UTF-8 charset: the leaf store keeps it whole
      const text = textOr(payload)
      // the fact as json, the page's words as a TEXT part beside it — read as words in the window (the zipper slices them), never as an escaped string inside the json
      if (text !== undefined) return { content: [{ kind: "json", value: fact }, { kind: "text", text }] }
    }
    if (payload.length === 0) return { content: [{ kind: "json", value: fact }] }
    // the stored payload: its descriptor stands before the pair, named in the pair by handle (a block part)
    const descriptor = await descriptorOf(deps.bytes, [payload], mediaType, "world")
    return {
      content: [{ kind: "json", value: { ...fact, head: clipChars(payload, 400) } }, { kind: "block", block: idOf(descriptor) }],
      appends: [descriptor],
    }
  }
}
