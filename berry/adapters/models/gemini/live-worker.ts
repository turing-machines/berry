import { parentPort, workerData } from "node:worker_threads"
import { GoogleGenAI, type LiveConnectConfig, type Session } from "@google/genai"

// The vendor SDK owns auth, serialization and the socket. A worker gives its
// setup wait a cancellable lifetime even before live.connect returns a Session.
const port = parentPort!
const options = workerData as { key: string; model: string; endpoint?: string; config: LiveConnectConfig }
const diagnostic = (error: unknown): string => String(error instanceof Error ? error.message : error).replaceAll(options.key, "[redacted]").slice(0, 2048)
let session: Session | undefined
port.on("message", (message: { method: "input" | "content" | "tools"; value: unknown }) => {
  try {
    if (!session) throw new Error("Gemini SDK session is not ready")
    if (message.method === "input") session.sendRealtimeInput(message.value as Parameters<Session["sendRealtimeInput"]>[0])
    else if (message.method === "content") session.sendClientContent(message.value as Parameters<Session["sendClientContent"]>[0])
    else if (message.method === "tools") session.sendToolResponse(message.value as Parameters<Session["sendToolResponse"]>[0])
  } catch (error) { port.postMessage({ kind: "error", message: diagnostic(error) }) }
})
const client = new GoogleGenAI({ apiKey: options.key,
  ...(options.endpoint === undefined ? {} : { httpOptions: { baseUrl: options.endpoint } }) })
void client.live.connect({ model: options.model, config: options.config, callbacks: {
  onmessage: event => port.postMessage({ kind: "event", event }),
  onerror: () => port.postMessage({ kind: "error", code: "gemini_transport_failed", message: "Gemini live transport failed" }),
  onclose: event => port.postMessage({ kind: "error", code: `gemini_ws_${event.code}`, message: `Gemini live connection closed (${event.code}): ${diagnostic(event.reason)}` }),
} }).then(value => { session = value; port.postMessage({ kind: "ready" }) }, error => port.postMessage({ kind: "error", message: diagnostic(error) }))
