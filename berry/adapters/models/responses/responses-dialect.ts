import { jsonObject, type Json } from "../../../utils/json.ts"
import type { ToolDefinition } from "../../../model.ts"

/** Stateless interpretation of visible text in an assembled Responses output.
 * Keys retain native part identity; continuation bytes are never mutated. */
export class ResponsesDialect {
  bind(_tools: readonly ToolDefinition[]): ResponsesDialect { return this }
  parameters(tool: ToolDefinition): Readonly<Record<string, Json>> { return tool.parameters }
  decode(_tool: string, value: Json): Json { return value }
  encode(_tool: string, value: Json): Json { return value }
  text(output: readonly Json[]): ReadonlyMap<Json, string> {
    const shown = new Map<Json, string>()
    for (const value of output) {
      const item = jsonObject(value, "Responses output item")
      if (item["type"] !== "message" || !Array.isArray(item["content"])) continue
      for (const value of item["content"]) {
        const part = jsonObject(value, "Responses message content")
        if (part["type"] !== "output_text") continue
        if (typeof part["text"] !== "string") throw new Error("Responses output text is not text")
        shown.set(part, part["text"])
      }
    }
    return shown
  }
}
