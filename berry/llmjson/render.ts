import { snapshot, type Json } from "./value.ts"

const object = (value: Json | undefined): Readonly<Record<string, Json>> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Readonly<Record<string, Json>> : undefined
const text = (value: Json | undefined): string | undefined => typeof value === "string" ? value : undefined
const escaped = (value: string): string => value.replace(/[\\`*_{}\[\]<>#|]/g, "\\$&").replace(/\r\n?|\n/g, "\n    ")

/** A one-way readable projection, never a replacement for the JSON state.
 * Names, ordering and field meanings come from the same annotated schema the
 * reducer receives. Repeated map entries share one set of field descriptions.
 * Validation, reference resolution and application policy remain the caller's. */
export const render = (value: Json, schema: Json): string => {
  value = snapshot(value)
  schema = snapshot(schema)
  const lines: string[] = [], meanings: string[] = []
  const described = new Set<Json>()
  const visit = (value: Json, schema: Json | undefined, name: string, depth: number): void => {
    const spec = object(schema)
    const title = escaped(text(spec?.title) ?? name)
    const description = text(spec?.description)
    if (description !== undefined && schema !== undefined && !described.has(schema)) {
      described.add(schema)
      meanings.push(`- **${title}:** ${escaped(description)}`)
    }
    const record = object(value)
    if (record !== undefined) {
      lines.push("", `${"#".repeat(Math.min(depth + 1, 6))} ${title}`)
      const properties = object(spec?.properties) ?? {}
      const keys = [...Object.keys(properties).filter(key => Object.hasOwn(record, key)), ...Object.keys(record).filter(key => !Object.hasOwn(properties, key))]
      if (!keys.length) lines.push("", "(empty)")
      for (const key of keys) visit(record[key]!, Object.hasOwn(properties, key) ? properties[key] : spec?.additionalProperties, key, depth + 1)
    } else if (Array.isArray(value)) {
      lines.push(`- **${title}:**${value.length ? "" : " (empty)"}`)
      for (const [index, item] of value.entries()) {
        if (object(item) !== undefined || Array.isArray(item)) visit(item, spec?.items, String(index), depth + 1)
        else lines.push(`  - ${escaped(typeof item === "string" ? item : String(item))}`)
      }
    } else lines.push(`- **${title}:** ${escaped(typeof value === "string" ? value : String(value))}`)
  }
  visit(value, schema, "State", 0)
  return [...lines, ...(meanings.length ? ["", "## Field meanings", "", ...meanings] : [])].join("\n").trim()
}
