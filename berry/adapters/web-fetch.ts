import type { Json } from "../tape/hash.ts"
import { clipChars, textOr } from "../tape/hash.ts"
import { idOf } from "../tape/block.ts"
import type { BlobStore } from "../tape/blob-store.ts"
import { descriptorOf } from "../tape/blob-store.ts"
import type { Handler } from "../processor/handler.ts"
import { faultOf, messageOf, operandOf } from "../processor/handler.ts"
import { logOf } from "../infra/log.ts"
import type { ToolDefinition } from "../processor/handler.ts"

const log = logOf("wire")

/** A declared type whose body is context material when it decodes. */
const textual = (mediaType: string): boolean => /^text\/|json|xml|javascript/.test(mediaType.split(";")[0] ?? "")

/**
 * The URL fetch adapter: one GET as a user tool. The answer is the
 * page's OWN bytes — no extraction, no rendering: refinement is a
 * program's business (run). A declared-textual body within the inline
 * ceiling is context material; anything larger, binary, or not UTF-8
 * rides the blob store, the descriptor wearing the media type the SERVER
 * declared (content-type — a declaration, never a sniff), its address
 * written in the result as a string (the result commits before the appends).
 * A non-2xx status is a FACT beside its body, never a fault — the model
 * judges; only a wire that refused or outlived the budget faults.
 */
/** The tool's wire, resident with its handler — control rides the
 * code, never the partition (the workspace is content, writable by programs). */
export const WEB_FETCH_TOOL: ToolDefinition = {
  "name": "web-fetch",
  "description": "Fetch one URL with a GET and return the page's OWN bytes — no extraction, no rendering (pipe through run for refinement). The result is { url, status, mediaType, size, … }: a textual body within the inline ceiling arrives as text; anything larger or binary is stored and the result carries { record, head }. `head` is the readable slice; a media payload (image, video) shows itself on `load` to a model that reads it, while a LARGE TEXTUAL body is a program's business — fetch it into a file inside `run` (curl -o, then grep/sed) and refine there; the stored record is not a file a program can open. The final url reflects redirects; a non-2xx status is a fact beside its body, never a fault. Use web-search to find pages, web-fetch to read one.",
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
    if (textual(mediaType) && payload.length <= deps.inlineLimit) {
      // declared text in a non-UTF-8 charset: the blob store keeps it whole
      const text = textOr(payload)
      if (text !== undefined) return { content: [{ kind: "json", value: { ...fact, text } }] }
    }
    if (payload.length === 0) return { content: [{ kind: "json", value: fact }] }
    const descriptor = descriptorOf(deps.bytes, payload, mediaType, "world")
    return {
      content: [{ kind: "json", value: { ...fact, record: idOf(descriptor) as string, head: clipChars(payload, 400) } }],
      appends: [descriptor],
    }
  }
}
