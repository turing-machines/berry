import { Type, type Schema } from "@google/genai"
import { isJsonObject, type Json } from "../../../utils/json.ts"
import { JsonToolValues } from "../json-tool-values.ts"

const native = (source: Readonly<Record<string, Json>>): Schema => ({
  type: String(source.type).toUpperCase() as Type,
  ...(typeof source.description === "string" ? { description: source.description } : {}),
  ...(isJsonObject(source.properties) ? { properties: Object.fromEntries(Object.entries(source.properties).map(([name, value]) => [name, native(value as Record<string, Json>)])) } : {}),
  ...(Array.isArray(source.required) ? { required: source.required as string[] } : {}),
  ...(isJsonObject(source.items) ? { items: native(source.items) } : {}),
  ...(typeof source.const === "string" ? { enum: [source.const] }
    : Array.isArray(source.enum) && source.enum.every(value => typeof value === "string") ? { enum: source.enum } : {}),
})

/** Google's typed Schema is a wire projection, not the machine's value grammar. */
export class GeminiToolSchema {
  readonly schema: Schema
  readonly #values: JsonToolValues
  constructor(source: Readonly<Record<string, Json>>, root = false) {
    this.#values = new JsonToolValues(source, root)
    this.schema = native(this.#values.schema)
  }
  decode(value: Json): Json { return this.#values.decode(value) }
  encode(value: Json): Json { return this.#values.encode(value) }
}
