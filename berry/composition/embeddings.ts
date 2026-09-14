import type { Embedder } from "../world/embedding.ts"
import { TeiEmbedder } from "../adapters/embeddings/tei.ts"
import { RemoteEmbedder } from "../adapters/embeddings/remote.ts"
import { OpenAIEmbedder } from "../adapters/embeddings/openai.ts"
import { TrigramEmbedder } from "../adapters/embeddings/trigram.ts"
import { cloudGateway, type ServiceConnection } from "./service-access.ts"

/** Explicit embedding placement. Missing hosted/BYOK configuration never falls back after a failure. */
export function embeddingService(connection: ServiceConnection, fetch: typeof globalThis.fetch = globalThis.fetch): Embedder {
  if (connection.mode === "cloud") return new RemoteEmbedder(`${cloudGateway(connection)}/embeddings`, connection.token, fetch)
  if (connection.mode === "self-host") return new TeiEmbedder(connection.endpoint, connection.key ? (url, options) => fetch(url, {
    ...options, redirect: "error", headers: { ...Object.fromEntries(new Headers(options?.headers)), authorization: `Bearer ${connection.key}` },
  }) : fetch)
  const env = connection.environment
  if (!env.BERRY_EMBED_MODEL) return new TrigramEmbedder()
  if (!env.OPENAI_API_KEY) throw new Error("embedding BYOK key is required")
  return new OpenAIEmbedder(env.BERRY_EMBED_MODEL, env.OPENAI_API_KEY, env.BERRY_EMBED_ENDPOINT ?? "https://api.openai.com/v1", fetch)
}
