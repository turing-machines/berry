import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import type { Content } from "../memory/block.ts"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { ToolDefinition } from "../processor/port.ts"
import type { Tool } from "../world/tool.ts"
import { httpDiagnostic } from "./http-diagnostic.ts"

type Hit = Readonly<{ address: string; kind: string; preview: string; score: number }>

/** Outside instrument over a derived index. Hits become capabilities only
 * after their canonical addresses are verified in this Memory (§16). */
export class RecallTool implements Tool {
  readonly definition: ToolDefinition = {
    name: "recall",
    description: "Find visible memory blocks by meaning. Returns ranked previews and typed block addresses; use load to read exact content.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Meaning to find." },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      required: ["query"],
      additionalProperties: false,
    },
  }
  readonly #url: string
  readonly #machineId: string
  readonly #memory: Memory
  readonly #fetch: typeof globalThis.fetch

  constructor(options: Readonly<{ url: string; machineId: string; memory: Memory; fetch?: typeof globalThis.fetch }>) {
    const parsed = new URL(options.url)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("recall URL must be HTTP(S)")
    if (options.machineId === "") throw new Error("recall machine identity must not be empty")
    this.#url = parsed.href.replace(/\/$/, "")
    this.#machineId = options.machineId
    this.#memory = options.memory
    this.#fetch = options.fetch ?? globalThis.fetch
  }

  async invoke(args: Json, signal?: AbortSignal): Promise<Content> {
    if (!CanonicalCodec.isRecord(args) || typeof args["query"] !== "string" || args["query"].trim() === "") throw new Error("recall.query must be a non-empty string")
    if (Object.keys(args).some((key) => !["query", "limit"].includes(key))) throw new Error("recall has an unknown argument")
    const limit = args["limit"] ?? 8
    if (!Number.isSafeInteger(limit) || (limit as number) < 1 || (limit as number) > 50) throw new Error("recall.limit must be between 1 and 50")
    const response = await this.#fetch(`${this.#url}/search?q=${encodeURIComponent(args["query"])}&k=${String(limit)}`, signal === undefined ? {} : { signal })
    if (!response.ok) {
      const diagnostic = await httpDiagnostic(response, ["error"])
      throw new Error(`recall service failed with HTTP ${response.status}${diagnostic === undefined ? "" : `: ${diagnostic}`}`)
    }
    const body: unknown = await response.json()
    if (!CanonicalCodec.isRecord(body) || body["machineId"] !== this.#machineId || !Array.isArray(body["hits"])) {
      throw new Error("recall service belongs to another machine or returned an invalid result")
    }
    const sourceHead = body["sourceHead"]
    const indexedHead = body["indexedHead"]
    if ((sourceHead !== undefined && typeof sourceHead !== "string") || (indexedHead !== undefined && typeof indexedHead !== "string")) {
      throw new Error("recall service returned invalid coverage")
    }
    const hits: Hit[] = []
    for (const held of body["hits"]) {
      if (!CanonicalCodec.isRecord(held) || typeof held["address"] !== "string" || typeof held["kind"] !== "string" || typeof held["preview"] !== "string" || typeof held["score"] !== "number" || !Number.isFinite(held["score"])) {
        throw new Error("recall service returned an invalid hit")
      }
      const address = Address.parse(held["address"])
      const block = this.#memory.get(address)
      if (block === undefined) throw new Error(`recall service returned an address outside this memory: ${held["address"]}`)
      if (!hits.some((hit) => hit.address === held["address"])) hits.push({ address: held["address"], kind: held["kind"], preview: held["preview"], score: held["score"] })
    }
    return [
      { kind: "json", value: { ok: true, sourceHead: sourceHead ?? null, indexedHead: indexedHead ?? null, hits } },
      ...hits.map((hit) => ({ kind: "block" as const, block: Address.parse(hit.address) })),
    ]
  }
}
