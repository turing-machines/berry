import type { Dialect } from "./dialect.ts"
import { namedMessage } from "./dialect.ts"

/**
 * THE OPENAI DIALECT: the vendor's own endpoint, or any OpenAI-compatible
 * server (vLLM, ollama) named by a catalog base_url on the same protocol.
 * The endpoint caps output with `max_completion_tokens`, takes Berry's
 * JSON Schema as published, routes nothing (it is its own host), and marks
 * no cache breakpoints (its prompt cache is automatic by prefix).
 */
export const openai: Dialect = {
  protocol: "openai",
  cap: "max_completion_tokens",
  schema: (parameters) => parameters,
  prepare: (request) => request,
  diagnostic: namedMessage,
}
