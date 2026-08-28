import type { Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { ToolDefinition } from "../processor/port.ts"
import type { Tool } from "./tool.ts"
import { toolArguments } from "./tool.ts"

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
    const fields = toolArguments(this.definition, args)
    if (typeof fields["peer"] !== "string" || fields["message"] === undefined) throw new Error("peer and message are required")
    const endpoint = this.#peers.get(fields["peer"])
    if (endpoint === undefined) throw new Error(`unknown peer ${fields["peer"]}`)
    const response = await this.#fetch(new URL("/send", endpoint), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: this.#json.stringify(fields["message"] as Json) }),
      ...(signal === undefined ? {} : { signal }),
    })
    if (!response.ok) throw new Error(`peer failed with HTTP ${response.status}`)
    const value = await response.json() as Json
    return [{ kind: "json", value: { ok: true, response: value } }]
  }
}
