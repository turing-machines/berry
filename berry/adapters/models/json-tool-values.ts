import { isJsonObject, type Json } from "../../utils/json.ts"
import { parseJson } from "../../utils/parse-json.cjs"

/** Reversible values for native tool grammars that cannot represent arbitrary
 * JSON unions. The original Processor schema remains the admission authority. */
export class JsonToolValues {
  readonly schema: Readonly<Record<string, Json>>
  readonly #opaque: boolean
  readonly #wrapped: boolean
  readonly #properties: ReadonlyMap<string, JsonToolValues>
  readonly #items: JsonToolValues | undefined

  constructor(source: Readonly<Record<string, Json>>, root = false) {
    const inferred = (value: Readonly<Record<string, Json>>): Json | undefined => value.type ?? (typeof value.const === "string" ? "string" : undefined)
    const alternatives = Array.isArray(source.anyOf) ? source.anyOf : []
    const types = alternatives.map(value => isJsonObject(value) ? inferred(value) : undefined)
    const type = inferred(source) ?? (types.length && types.every(value => value === "string") ? "string" : undefined)
    this.#opaque = !["object", "array", "string", "number", "integer", "boolean"].includes(String(type))
      || (type === "object" && ((!isJsonObject(source.properties) && source.additionalProperties !== false) || (source.additionalProperties !== undefined && source.additionalProperties !== false)))
      || (type === "array" && !isJsonObject(source.items))
    this.#wrapped = root && this.#opaque
    this.#properties = new Map(!this.#opaque && isJsonObject(source.properties)
      ? Object.entries(source.properties).map(([name, value]) => [name, new JsonToolValues(isJsonObject(value) ? value : {})]) : [])
    this.#items = !this.#opaque && isJsonObject(source.items) ? new JsonToolValues(source.items) : undefined
    const description = typeof source.description === "string" ? source.description : ""
    const schema: Record<string, Json> = this.#opaque ? { type: "string",
      description: `${description}${description ? " " : ""}Use plain text for a text value, or JSON text for objects, arrays, numbers, booleans and null. JSON-quote text that must stay literal despite looking like JSON. Original schema: ${JSON.stringify(source)}` }
      : { ...source, type: type!,
        ...(type === "object" ? { properties: Object.fromEntries([...this.#properties].map(([name, value]) => [name, value.schema])) } : {}),
        ...(this.#items ? { items: this.#items.schema } : {}) }
    this.schema = this.#wrapped ? { type: "object", additionalProperties: false, properties: { json: schema }, required: ["json"] } : schema
  }

  decode(value: Json): Json {
    if (this.#opaque) {
      if (this.#wrapped) value = isJsonObject(value) && Object.keys(value).length === 1 ? value.json! : null
      if (typeof value !== "string") throw new Error("Native opaque argument must contain JSON text")
      // This field deliberately admits prose as well as JSON. Repair would
      // turn a news paragraph containing commas into an invented JSON array.
      try { return parseJson(value, { repair: false }) as Json } catch { return value }
    }
    if (Array.isArray(value) && this.#items) return value.map(item => this.#items!.decode(item))
    if (isJsonObject(value)) return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, this.#properties.has(name) ? this.#properties.get(name)!.decode(item) : item]))
    return value
  }

  encode(value: Json): Json {
    if (this.#opaque) return this.#wrapped ? { json: JSON.stringify(value) } : JSON.stringify(value)
    if (Array.isArray(value) && this.#items) return value.map(item => this.#items!.encode(item))
    if (isJsonObject(value)) return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, this.#properties.has(name) ? this.#properties.get(name)!.encode(item) : item]))
    return value
  }
}
