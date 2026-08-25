import type { Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { ToolDefinition } from "../processor/compile.ts"
import type { Tool } from "./tool.ts"

/** A remote machine reached as an explicit tool, never as shared memory. */
export class Peer implements Tool {
  readonly definition: ToolDefinition = {
    name: "peer",
    description: "Send a JSON message to a configured Berry peer.",
    parameters: {
      type: "object",
      properties: { peer: { type: "string" }, message: CanonicalCodec.valueSchema },
      required: ["peer", "message"],
      additionalProperties: false,
    },
  }
  readonly #peers: ReadonlyMap<string, URL>
  readonly #fetch: typeof globalThis.fetch
  readonly #json = new CanonicalCodec()

  constructor(peers: Readonly<Record<string, string>>, fetcher: typeof globalThis.fetch = globalThis.fetch) {
    this.#peers = new Map(Object.entries(peers).map(([name, url]) => [name, new URL(url)]))
    this.#fetch = fetcher
  }

  async invoke(args: Json, signal?: AbortSignal): Promise<Content> {
    if (!this.#json.isRecord(args) || typeof args["peer"] !== "string" || args["message"] === undefined) throw new Error("peer and message are required")
    if (Object.keys(args).some((key) => !["peer", "message"].includes(key))) throw new Error("peer has an unknown argument")
    const endpoint = this.#peers.get(args["peer"])
    if (endpoint === undefined) throw new Error(`unknown peer ${args["peer"]}`)
    const response = await this.#fetch(new URL("/send", endpoint), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: this.#json.stringify(args["message"] as Json) }),
      ...(signal === undefined ? {} : { signal }),
    })
    if (!response.ok) throw new Error(`peer failed with HTTP ${response.status}`)
    const value = await response.json() as Json
    return [{ kind: "json", value: { ok: true, response: value } }]
  }
}
