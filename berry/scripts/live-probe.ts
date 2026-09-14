import { fileURLToPath } from "node:url"
import { Environment } from "../utils/env.ts"
import { ModelCatalog } from "../adapters/models/model-catalog.ts"
import { ModelFactory } from "../adapters/models/model-factory.ts"
import type { Context, LiveSession } from "../model.ts"

// A bounded provider smoke test, not a call UI or a second machine runner.
const environment = new Environment(process.env)
environment.load(fileURLToPath(new URL("../../.env", import.meta.url)))
const catalog = ModelCatalog.fromFile(fileURLToPath(new URL("../catalog/models.yaml", import.meta.url)))
const name = process.argv[2] ?? "gemini-live"
const factory = new ModelFactory({ catalog, authority: () => ({ environment: environment.snapshot() }), maxAttempts: 1,
  maxRequestBytes: 65536, timeoutMs: 20_000, fetch: globalThis.fetch })
const context: Context = {
  request: "live-probe", system: "Reply in English with two spoken words: Connection ready.",
  messages: [{ role: "user", content: [{ kind: "text", text: "Say connection ready." }] }], tools: [], addresses: [],
}
let session: LiveSession | undefined
let audioBytes = 0
let usageEvents = 0
const receipts: unknown[] = []
const started = performance.now()
try {
  session = await factory.openLive(name, { context, maxDurationMs: 25_000,
    onInput: () => { throw new Error("Unexpected microphone input in provider probe") },
    onEvent: event => {
      if (event.kind === "audio") audioBytes += event.data.byteLength
      if (event.kind === "usage") { usageEvents++; receipts.push(event) }
    },
  }, { maxOutput: 128 })
  const result = await session.generate(context)
  if (!audioBytes || result.finishReason !== "yield" || result.items.some(item => item.kind === "call")) throw new Error("Provider did not complete the expected audio response")
  console.log(JSON.stringify({ model: name, connected: true, finishReason: result.finishReason, audioBytes, usageEvents,
    text: result.items.filter(item => item.kind === "text").map(item => item.text), usage: result.usage, receipts, ms: Math.round(performance.now() - started) }, null, 2))
} catch (error) {
  // SDK diagnostics can include request URLs. Never print credentials.
  const entry = catalog.entry(name)
  const key = environment.get(entry.provider.authEnv)
  const message = error instanceof Error ? error.message : String(error)
  console.error(key ? message.replaceAll(key, "[redacted]") : message)
  process.exitCode = 1
} finally { session?.close() }
