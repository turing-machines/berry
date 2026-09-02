import OpenAI from "openai"
import type { Json } from "../memory/codec.ts"
import type { Protocol } from "../model/catalog.ts"

/**
 * THE PROVIDER DIALECT (§9): everything one endpoint writes differently
 * from another, stated once per provider in its own adapter — the
 * endpoint, its word for the output cap, the schema flavor its hosts
 * accept, the words it wants on the request (routing, cache marks), and
 * how it spells a refusal. The carrier (chat-model.ts) is mechanism over
 * every dialect and holds no provider quirk; the chat wire (chat-wire.ts)
 * is the neutral notation both speak. A vendor reached THROUGH a router is
 * the router's quirk, so it lives in the router's adapter and nowhere else.
 */
export type WireRequest = { [key: string]: unknown }

export type Dialect = Readonly<{
  protocol: Protocol
  /** the vendor default endpoint; the catalog's word wins over it */
  baseUrl?: string
  /** this endpoint's own word for the output cap */
  cap: string
  /** the published JSON Schema compiled to what every host behind this
   * endpoint accepts — the record keeps Berry's schema, the wire gets the flavor */
  schema(parameters: Json): Json
  /** the provider's own words on a rendered request: routing, cache marks */
  prepare(request: WireRequest, options: Readonly<{ upstream?: readonly string[] }>): WireRequest
  /** THE BOUNDED DIAGNOSTIC of a refusal (§10): named fields only, never
   * the whole body, never markup; 300 characters */
  diagnostic(error: unknown): string
}>

/** The message field a provider names on its refusal, bounded; the
 * error's own words when no field stands. */
export const namedMessage = (error: unknown): string => {
  const held = error instanceof OpenAI.APIError ? (error.error as { message?: unknown } | undefined) : undefined
  const written = typeof held?.message === "string" && held.message !== "" ? held.message : String(error)
  return written.replace(/\s+/g, " ").slice(0, 300)
}
