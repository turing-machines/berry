import { isJsonObject, type Json } from "../../utils/json.ts"
import { parseJson } from "../../utils/parse-json.cjs"
import type { PublicReader } from "./public-http.ts"

export type PreviewMetadata = Readonly<{ title: string; description: string; image: string }>

/** Provider endpoint discovery is separate from card rendering and public egress policy. */
export class OEmbedMetadata {
  readonly #http: PublicReader
  constructor(http: PublicReader) { this.#http = http }

  async read(url: URL, signal: AbortSignal): Promise<PreviewMetadata | undefined> {
    const host = url.hostname
    const id = host === "youtu.be" ? url.pathname.slice(1)
      : ["youtube.com", "www.youtube.com", "m.youtube.com"].includes(host)
        ? url.pathname === "/watch" ? url.searchParams.get("v") : /^\/(?:shorts|embed|live)\/([^/]+)$/.exec(url.pathname)?.[1]
        : undefined
    if (!id || !/^[\w-]{11}$/.test(id)) return undefined
    const endpoint = new URL("https://www.youtube.com/oembed")
    endpoint.searchParams.set("url", `https://www.youtube.com/watch?v=${id}`)
    endpoint.searchParams.set("format", "json")
    const reply = await this.#http.read(endpoint, 32 * 1024, signal)
    if (!reply.complete || reply.type !== "application/json") return undefined
    const data = parseJson(new TextDecoder().decode(reply.bytes)) as Json
    if (!isJsonObject(data) || data["version"] !== "1.0" || typeof data["title"] !== "string") return undefined
    // oEmbed HTML is active content and never enters a preview card.
    return { title: data["title"], description: typeof data["author_name"] === "string" ? data["author_name"] : "",
      image: typeof data["thumbnail_url"] === "string" ? data["thumbnail_url"] : "" }
  }
}
