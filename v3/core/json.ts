/** Canonical JSON value domain (ARCHITECTURE §3). Blocks carry only these values. */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | Readonly<{ [key: string]: JsonValue }>

export type JsonObject = Readonly<{ [key: string]: JsonValue }>

export const isJsonObject = (value: JsonValue | undefined): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value)
