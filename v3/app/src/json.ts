/**
 * The one JSON vocabulary of this surface. It was defined twice — once in
 * the transport (api.ts) and once in the spec reader — and two spellings of
 * one primitive is how the same value passes one door's check and fails the
 * other's. Every module imports it from here; nobody redeclares it.
 */
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

export const isObject = (value: unknown): value is { [key: string]: JsonValue } =>
  typeof value === "object" && value !== null && !Array.isArray(value)
