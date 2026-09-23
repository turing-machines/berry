import { parentPort, workerData } from "node:worker_threads"
import { WebRtcRoad, type WebRtcOptions } from "./webrtc-road.ts"
import type { Json } from "../../utils/json.ts"

// The media road on a thread of its own: the machine's loop hands it PCM and signals over the port and hears its
// signals, microphone PCM and counters back; nothing that pauses the machine pauses the playout clock.
const port = parentPort!
const message = (error: unknown): string => (error instanceof Error ? error.message : "media transport failed").slice(0, 2048)
const road = new WebRtcRoad(workerData as WebRtcOptions, {
  onSignal: value => port.postMessage({ kind: "signal", message: value }),
  onAudio: (pcm, source) => { const copy = new Uint8Array(pcm).slice(); port.postMessage({ kind: "audio", pcm: copy.buffer, source }, [copy.buffer]) },
  onClose: error => port.postMessage({ kind: "close", ...(error === undefined ? {} : { message: message(error) }) }),
})
void road.ready.then(() => port.postMessage({ kind: "ready" }), () => undefined)
const report = (): void => port.postMessage({ kind: "stats", value: road.stats() })
const stats = setInterval(report, 2000)
stats.unref()
port.on("message", (value: Readonly<{ kind: string; id?: number; message?: Json; rates?: { input: number; output: number }; pcm?: ArrayBuffer; drain?: boolean }>) => {
  void (async () => {
    try {
      if (value.kind === "signal") { await road.signal(value.message ?? null); port.postMessage({ kind: "done", id: value.id }) }
      else if (value.kind === "configure") road.configure(value.rates!)
      else if (value.kind === "write") road.write(new Uint8Array(value.pcm!))
      else if (value.kind === "cut") road.cut()
      else if (value.kind === "close") {
        clearInterval(stats)
        try { await road.close(value.drain) } finally { report(); port.postMessage({ kind: "done", id: value.id }); port.close() }
      }
    } catch (error) {
      if (value.id !== undefined) port.postMessage({ kind: "failed", id: value.id, message: message(error) })
      else port.postMessage({ kind: "close", message: message(error) })
    }
  })()
})
