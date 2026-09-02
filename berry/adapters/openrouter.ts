import OpenAI from "openai"
import type { Json } from "../memory/codec.ts"
import { CanonicalCodec } from "../memory/codec.ts"
import type { Dialect, WireRequest } from "./dialect.ts"
import { namedMessage } from "./dialect.ts"

/**
 * THE OPENROUTER DIALECT: one endpoint in front of many hosts, so its
 * quirks are the union of theirs — and every one of them stops here.
 *
 * - The output cap is `max_tokens`.
 * - Routing: a catalog entry may pin the hosts a wire id runs on, in
 *   order, no fallback beyond (`provider: { order, allow_fallbacks: false }`).
 * - Cache marks: a breakpoint on the system words and one on the window's
 *   last message make every byte before them a reusable prefix on the
 *   hosts that honor the notation; the others see plain text parts.
 * - THE SCHEMA FLAVOR: a host behind the router may read JSON Schema as a
 *   stricter dialect — Moonshot refuses any node without `type`
 *   ("properties.base.anyOf: type is not defined") — so every node the
 *   wire carries states its type, derived from what the node already says
 *   (a const, an enum, its branches, its shape); the published schema in
 *   the record is untouched and the processor validates against it alone.
 * - A refusal names the upstream that refused and its raw words under
 *   `metadata`, the one place the router forwards them.
 */
const JSON_TYPES = ["null", "boolean", "number", "string", "array", "object"] as const

const typeOfValue = (value: Json): string =>
  value === null ? "null" : Array.isArray(value) ? "array" : typeof value === "boolean" ? "boolean" : typeof value === "number" ? (Number.isInteger(value) ? "integer" : "number") : typeof value === "string" ? "string" : "object"

const typesOf = (schema: Json): readonly string[] => {
  if (!CanonicalCodec.isRecord(schema)) return [...JSON_TYPES]
  const type = schema["type"]
  if (typeof type === "string") return [type]
  if (Array.isArray(type)) return type.filter((held): held is string => typeof held === "string")
  return [...JSON_TYPES]
}

/** Every node states its type — the flavor the strictest host reads. */
export const flavorSchema = (schema: Json): Json => {
  if (!CanonicalCodec.isRecord(schema)) return schema
  const out: { [key: string]: Json } = { ...schema }
  const branches = ["anyOf", "oneOf", "allOf"] as const
  for (const key of branches) {
    const held = out[key]
    if (Array.isArray(held)) out[key] = held.map(flavorSchema)
  }
  const properties = out["properties"]
  if (CanonicalCodec.isRecord(properties)) out["properties"] = Object.fromEntries(Object.entries(properties).map(([name, held]) => [name, flavorSchema(held)]))
  const items = out["items"]
  if (items !== undefined) out["items"] = Array.isArray(items) ? items.map(flavorSchema) : flavorSchema(items)
  const additional = out["additionalProperties"]
  if (CanonicalCodec.isRecord(additional)) out["additionalProperties"] = flavorSchema(additional)
  if (out["type"] === undefined) {
    let types: readonly string[]
    if (out["const"] !== undefined) types = [typeOfValue(out["const"])]
    else if (Array.isArray(out["enum"])) types = out["enum"].map(typeOfValue)
    else if (branches.some((key) => Array.isArray(out[key]))) types = branches.flatMap((key) => (Array.isArray(out[key]) ? (out[key] as Json[]).flatMap(typesOf) : []))
    else if (properties !== undefined || additional !== undefined) types = ["object"]
    else if (items !== undefined) types = ["array"]
    else types = [...JSON_TYPES]
    const unique = [...new Set(types)]
    out["type"] = unique.length === 1 ? (unique[0] as string) : unique
  }
  return out
}

/** Prompt caching where the notation is honored: a breakpoint on the
 * system words and one on the window's last message. Two of the four
 * allowed breakpoints. */
const withCache = (messages: readonly { [key: string]: Json }[]): readonly { [key: string]: Json }[] => {
  const mark = (content: Json): Json =>
    typeof content === "string"
      ? [{ type: "text", text: content, cache_control: { type: "ephemeral" } }]
      : Array.isArray(content)
        ? content.map((part, at) =>
          at === content.length - 1 && typeof part === "object" && part !== null && !Array.isArray(part) && (part as { type?: Json }).type === "text"
            ? { ...(part as { [key: string]: Json }), cache_control: { type: "ephemeral" } }
            : part)
        : content
  return messages.map((message, at) => {
    const boundary = (at === 0 && message["role"] === "system") || at === messages.length - 1
    return boundary ? { ...message, content: mark(message["content"] as Json) } : message
  })
}

const prepare = (request: WireRequest, options: Readonly<{ upstream?: readonly string[] }>): WireRequest => ({
  ...request,
  messages: withCache(request["messages"] as readonly { [key: string]: Json }[]),
  ...(options.upstream === undefined ? {} : { provider: { order: [...options.upstream], allow_fallbacks: false } }),
})

const diagnostic = (error: unknown): string => {
  const held = error instanceof OpenAI.APIError ? (error.error as { metadata?: { raw?: unknown; provider_name?: unknown } } | undefined) : undefined
  const parts = [
    namedMessage(error),
    typeof held?.metadata?.provider_name === "string" ? `upstream ${held.metadata.provider_name}` : undefined,
    typeof held?.metadata?.raw === "string" ? held.metadata.raw : held?.metadata?.raw !== undefined ? JSON.stringify(held.metadata.raw) : undefined,
  ].filter((part): part is string => part !== undefined && part !== "")
  return parts.join(" — ").replace(/\s+/g, " ").slice(0, 300)
}

export const openrouter: Dialect = {
  protocol: "openrouter",
  baseUrl: "https://openrouter.ai/api/v1",
  cap: "max_tokens",
  schema: flavorSchema,
  prepare,
  diagnostic,
}
