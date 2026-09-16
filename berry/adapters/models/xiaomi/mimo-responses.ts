import type { ToolDefinition } from "../../../model.ts"
import type { Json } from "../../../utils/json.ts"
import { ResponsesDialect } from "../responses/responses-dialect.ts"
import { JsonToolValues } from "../json-tool-values.ts"

/** MiMo writes its calls in an XML parameter grammar, `<parameter=value>…</parameter>`, and the vendor's host reads
 * them by the declared schema: a parameter of one declared type arrives whole, a parameter of several types, the
 * machine's unconstrained JSON value, arrives cut at its first byte, `{"value": `, the whole call left in the words
 * as markup (catalog eval 2026-09-16: forty generations of the same cut `store` until the deadline, the refusal
 * naming a loss the model could not mend). So an unconstrained value is declared a string carrying JSON text, the
 * reversible grammar MiniMax rides; typed parameters stand as written. */
export class MiMoResponsesDialect extends ResponsesDialect {
  readonly #values: ReadonlyMap<string, JsonToolValues>
  constructor(tools: readonly ToolDefinition[] = []) {
    super()
    this.#values = new Map(tools.map(tool => [tool.name, new JsonToolValues(tool.parameters, true)]))
  }
  override bind(tools: readonly ToolDefinition[]): ResponsesDialect { return new MiMoResponsesDialect(tools) }
  override parameters(tool: ToolDefinition): Readonly<Record<string, Json>> { return this.#values.get(tool.name)?.schema ?? tool.parameters }
  override decode(tool: string, value: Json): Json { return this.#values.has(tool) ? this.#values.get(tool)!.decode(value) : value }
  override encode(tool: string, value: Json): Json { return this.#values.has(tool) ? this.#values.get(tool)!.encode(value) : value }
}
