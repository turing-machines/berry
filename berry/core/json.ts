/**
 * JSON is the machine's one value language (§2). `JsonValue` is exactly what
 * the canonical codec can encode; nothing else crosses a core boundary.
 */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | Readonly<{ [key: string]: JsonValue }>

export type JsonObject = Readonly<{ [key: string]: JsonValue }>

export const isJsonObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** The one observed-type name a teaching fault states — "array",
 * "null" or the primitive typeof. */
export const jsonTypeOf = (value: JsonValue): string =>
  Array.isArray(value) ? "array" : value === null ? "null" : typeof value
