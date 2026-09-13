import { Type, type Schema } from "@google/genai"
import { isJsonObject, type Json } from "../../../utils/json.ts"
import { parseJson } from "../../../utils/parse-json.cjs"

/** Native function schemas are a subset of the machine's JSON value language.
 * Opaque values use a reversible JSON string; they never become plain text by
 * accident. Processor still validates the original tool definition. */
export class GeminiToolSchema {
  readonly schema: Schema
  readonly #opaque: boolean
  readonly #wrapped: boolean
  readonly #properties: ReadonlyMap<string, GeminiToolSchema>
  readonly #items: GeminiToolSchema | undefined

  constructor(source: Readonly<Record<string, unknown>>, root = false) {
    const alternatives = Array.isArray(source.anyOf) ? source.anyOf : []
    const inferred = (value: Readonly<Record<string, unknown>>): unknown => value.type ?? (typeof value.const === "string" ? "string" : undefined)
    const types = alternatives.map(value => isJsonObject(value) ? inferred(value) : undefined)
    const type = inferred(source) ?? (types.length && types.every(value => value === "string") ? "string" : undefined)
    this.#opaque = !["object", "array", "string", "number", "integer", "boolean"].includes(String(type))
      || (type === "object" && ((!isJsonObject(source.properties) && source.additionalProperties !== false) || (source.additionalProperties !== undefined && source.additionalProperties !== false)))
      || (type === "array" && !isJsonObject(source.items))
    this.#properties = new Map(!this.#opaque && isJsonObject(source.properties)
      ? Object.entries(source.properties).map(([name, value]) => [name, new GeminiToolSchema(isJsonObject(value) ? value : {})]) : [])
    this.#items = !this.#opaque && isJsonObject(source.items) ? new GeminiToolSchema(source.items) : undefined
    const description = typeof source.description === "string" ? source.description : ""
    this.#wrapped = root && this.#opaque
    const schema: Schema = this.#opaque ? { type: Type.STRING,
      description: `${description}${description ? " " : ""}Use plain text for a text value, or JSON text for objects, arrays, numbers, booleans and null. JSON-quote text that must stay literal despite looking like JSON. Original schema: ${JSON.stringify(source)}` }
      : { type: String(type).toUpperCase() as Type,
        ...(description ? { description } : {}),
        ...(type === "object" ? { properties: Object.fromEntries([...this.#properties].map(([name, value]) => [name, value.schema])),
          ...(Array.isArray(source.required) ? { required: source.required as string[] } : {}) } : {}),
        ...(this.#items ? { items: this.#items.schema } : {}),
        ...(typeof source.const === "string" ? { enum: [source.const] } : Array.isArray(source.enum) && source.enum.every(value => typeof value === "string") ? { enum: source.enum } : {}),
      }
    this.schema = this.#wrapped ? { type: Type.OBJECT, properties: { json: schema }, required: ["json"] } : schema
  }

  decode(value: Json): Json {
    if (this.#opaque) {
      if (this.#wrapped) value = isJsonObject(value) && Object.keys(value).length === 1 ? value.json! : null
      if (typeof value !== "string") throw new Error("Gemini opaque argument must contain JSON text")
      try { return parseJson(value) as Json } catch { return value }
    }
    if (Array.isArray(value) && this.#items) return value.map(item => this.#items!.decode(item))
    if (isJsonObject(value)) return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, this.#properties.has(name) ? this.#properties.get(name)!.decode(item) : item]))
    return value
  }

  encode(value: Json): Json {
    if (this.#opaque) return this.#wrapped ? { json: JSON.stringify(value) } : JSON.stringify(value)
    if (Array.isArray(value) && this.#items) return value.map(item => this.#items!.encode(item))
    if (isJsonObject(value)) return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, this.#properties.get(name)?.encode(item) ?? item]))
    return value
  }
}
