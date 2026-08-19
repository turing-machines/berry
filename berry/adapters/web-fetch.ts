import type { Json } from "../tape/hash.ts"
import { idOf } from "../tape/block.ts"
import type { Bytes } from "../tape/bytes.ts"
import { descriptorOf } from "../tape/bytes.ts"
import type { Handler } from "../machine/instructions.ts"
import { argsOf, failure } from "../machine/instructions.ts"
import { logOf } from "../infra/log.ts"

const log = logOf("wire")

const strict = new TextDecoder("utf-8", { fatal: true })

/** A declared type whose body is context material when it decodes. */
const textual = (mediaType: string): boolean => /^text\/|json|xml|javascript/.test(mediaType.split(";")[0] ?? "")

/**
 * The URL fetch adapter: one GET as a user tool. The answer is the
 * page's OWN bytes — no extraction, no rendering: refinement is a
 * program's business (run). A declared-textual body within the inline
 * ceiling is context material; anything larger, binary, or not UTF-8
 * rides the plane, the descriptor wearing the media type the SERVER
 * declared (content-type — a declaration, never a sniff), its address
 * spelled in the pair as a string (the pair commits before the appends).
 * A non-2xx status is a FACT beside its body, never a fault — the model
 * judges; only a wire that refused or outlived the budget faults.
 */
export const webFetch = (
  seat: Readonly<{ bytes: Bytes; inlineLimit: number; budgetMs?: number; fetcher?: typeof globalThis.fetch }>,
): Handler => {
  const fetcher = seat.fetcher ?? globalThis.fetch
  const budgetMs = seat.budgetMs ?? 30_000
  return async ({ args }) => {
    const input = argsOf(args)
    const spelled = typeof args === "string" ? args : typeof input["url"] === "string" ? input["url"] : undefined
    if (spelled === undefined || spelled === "") {
      return failure("url_missing", { expected: 'web-fetch { url: "https://…" } — one GET, the page\'s own bytes back' })
    }
    let url: URL
    try {
      url = new URL(spelled)
    } catch {
      return failure("url_invalid", { observed: spelled.slice(0, 120), expected: "an absolute URL" })
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return failure("url_unsupported", {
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
      return failure("fetch_failed", {
        observed: String(error instanceof Error ? error.message : error).slice(0, 200),
        hint: "the wire refused or the fetch outlived its budget; check the address or retry",
      })
    }
    const mediaType = response.headers.get("content-type") ?? "application/octet-stream"
    log.info("fetch", { url: url.href.slice(0, 120), status: response.status, ms: Date.now() - started, size: payload.length })
    const fact: { [key: string]: Json } = {
      url: response.url === "" ? url.href : response.url, // redirects land on the final address
      status: response.status,
      mediaType,
      size: payload.length,
    }
    if (textual(mediaType) && payload.length <= seat.inlineLimit) {
      try {
        return { content: [{ kind: "json", value: { ...fact, text: strict.decode(payload) } }] }
      } catch {
        /* declared text in a non-UTF-8 charset: the plane keeps it whole */
      }
    }
    if (payload.length === 0) return { content: [{ kind: "json", value: fact }] }
    const descriptor = descriptorOf(seat.bytes, payload, mediaType, "machine")
    // the head clip cuts by characters, never bytes — a torn multibyte
    // character would teach mojibake instead of the page's own lead
    const head = new TextDecoder("utf-8").decode(payload.slice(0, 400), { stream: true })
    return {
      content: [{ kind: "json", value: { ...fact, record: idOf(descriptor) as string, head } }],
      appends: [descriptor],
    }
  }
}
