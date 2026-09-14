import { resolve } from "node:path"
import { embeddingService } from "../composition/embeddings.ts"
import { SemanticIndex } from "./semantic.ts"

const positive = (name: string, fallback: number): number => {
  const raw = process.env[name]
  const value = raw === undefined || raw === "" ? fallback : Number(raw)
  if (!Number.isSafeInteger(value) || value <= 0 || value > 65_535) throw new Error(`${name} must be an integer from 1 to 65535`)
  return value
}

const door = process.env["BERRY_DOOR"] ?? "http://127.0.0.1:8787"
const directory = resolve(process.env["BERRY_INDEX_DIR"] ?? ".berry-index")
const embedUrl = process.env["BERRY_EMBED_URL"]
const index = await SemanticIndex.start({
  door,
  directory,
  port: positive("BERRY_RECALL_PORT", 7787),
  ...(process.env.BERRY_CLOUD_GATEWAY || embedUrl || process.env.BERRY_EMBED_MODEL ? { embedder: embeddingService(process.env.BERRY_CLOUD_GATEWAY
    ? { mode: "cloud", gateway: process.env.BERRY_CLOUD_GATEWAY, token: process.env.BERRY_CLOUD_TOKEN ?? "" }
    : embedUrl ? { mode: "self-host", endpoint: embedUrl } : { mode: "byok", environment: process.env }) } : {}),
  log: {
    info: (message, data) => console.error(JSON.stringify({ level: "info", channel: "indexer", message, data })),
    fault: (message, data) => console.error(JSON.stringify({ level: "fault", channel: "indexer", message, data })),
  },
})

console.log(`berry semantic index ${index.url} — reading ${door}`)
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void index.close().finally(() => process.exit(0)))
}
