import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import type { LiveOptions } from "../model.ts"
import { RuntimeChannel, RuntimeExecutorServer, RuntimePool, LinuxWriterLocks, ModelCatalog, runtimeRoute, type RuntimeEndpoint, type MachineHost, type ExecutorCapacity } from "../public.ts"

// Local deterministic acceptance/measurement endpoint. No provider credentials,
// container or user directory is used by this fixture.
type Value = Parameters<RuntimeChannel["request"]>[1]
type Boot = { root: string; id: string; delayMs?: number; failClose?: boolean; chromium?: string }
const catalog = ModelCatalog.fromText("providers: { fixture: { protocol: openai, auth_env: UNUSED } }\nmodels: { fixture: { provider: fixture, wire: fixture, max_output: 128, modalities: { input: [text, file], output: [text] } }, voice: { provider: fixture, wire: fixture, max_output: 128, interaction: live, modalities: { input: [text, audio], output: [text, audio] } } }")

// Deterministic provider boundary; the real call lifecycle and WebRTC stay intact.
const live = (options: LiveOptions) => {
  let ended = false, frames = 0
  return { rate: { input: 24000, output: 24000 },
    input: (data: Uint8Array) => {
      if (ended) return
      options.onEvent({ kind: "audio", item: "echo", data })
      // A transcript the record refuses is dropped, the way every provider adapter drops it; a call ends only by hangup.
      if (++frames % 250 === 0) void Promise.resolve(options.onInput(`Spoken fixture turn ${frames / 250}.`)).catch(() => undefined)
    },
    generate: async () => ({ items: [], finishReason: "yield" as const }),
    close: () => { if (!ended) { ended = true; options.onEvent({ kind: "end" }) } },
  }
}
class FixtureMount implements RuntimeEndpoint {
  readonly ready: Promise<Value>
  readonly #lifetime = new AbortController()
  #host: MachineHost | undefined
  #closing: Promise<void> | undefined
  readonly #boot: Boot
  #pdfReads = 0
  constructor(pool: RuntimePool, boot: Boot) {
    this.#boot = boot
    this.ready = Promise.resolve().then(async () => {
      if (boot.delayMs) await delay(boot.delayMs, undefined, { signal: this.#lifetime.signal })
      this.#lifetime.signal.throwIfAborted()
      this.#host = await pool.mount(boot.id, { access: { authorize: request => request.headers.authorization === `Bearer ${boot.id}` ? { allowed: true } : { allowed: false, status: 403 } }, runtime: {
        catalog, environment: { BERRY_DIR: join(boot.root, boot.id, "state"), BERRY_WORKSPACE: join(boot.root, boot.id, "files"), BERRY_MODEL: "fixture", BERRY_COMPUTER_UNSAFE: "1", BERRY_WEB: "off", LOG: "off" },
        ...(boot.chromium ? { browserCommand: [process.execPath, new URL("../adapters/browser/chromium-host.ts", import.meta.url).pathname, boot.chromium, "--no-sandbox", "--profile-root", join(boot.root, boot.id, "profile")] } : {}),
        models: { create: () => ({ generate: async (_context, signal) => {
          if (_context.messages.some(message => message.content.some(part => part.kind === "data" && part.mediaType === "application/pdf"))) this.#pdfReads++
          await delay(25, undefined, { signal })
          return { items: [{ kind: "text", text: `answer-${boot.id}` }], finishReason: "stop" }
        } }), openLive: async (_name, options) => live(options) },
      } })
      return { port: this.#host.address()!.port }
    })
  }
  async request(value: Value): Promise<Value> {
    await this.ready
    const kind = (value as { kind?: string })?.kind
    if (kind === "evidence") return { pdfReads: this.#pdfReads }
    if (kind === "prepare") return this.#host!.prepareUpdate()
    if (kind === "exhaust") {
      // Fixture-only: grow the V8 heap past the executor's old-space limit so V8
      // aborts the whole process, the physical failure a shared cohort must
      // survive as one. Heap arrays, not ArrayBuffers: external memory is not
      // bounded by the heap limit and would exhaust the host instead.
      const retained: number[][] = []
      for (let n = 0; n < 256; n++) { retained.push(new Array<number>(1 << 20).fill(n + 0.5)); await delay(1) }
      throw new Error("fixture heap exhaustion did not abort the executor")
    }
    this.#host!.cancelUpdate()
    return null
  }
  close(): Promise<void> {
    return this.#closing ??= Promise.resolve().then(async () => {
      this.#lifetime.abort()
      await this.ready.catch(() => undefined)
      await this.#host?.close()
      if (this.#boot.failClose) throw new Error("injected uncertain close")
    })
  }
}
if (!process.send) throw new Error("fixture requires executor IPC")
const channel = new RuntimeChannel(message => new Promise((resolve, reject) => { process.send!(message as object, error => error ? reject(error) : resolve()) }))
let server: RuntimeExecutorServer | undefined, pool: RuntimePool | undefined, closing = false
const close = async () => {
  if (closing) return
  closing = true; channel.close()
  try { await server?.close(); await pool?.close() } finally { process.exit(0) }
}
process.once("SIGTERM", () => { void close() })
process.once("disconnect", () => { void close() })
channel.signal.addEventListener("abort", () => { void close() }, { once: true })
process.on("message", message => {
  if (closing) return
  if (!server) {
    const frame = message as { route: unknown; value: { parentPid: number; capacity: ExecutorCapacity } }
    if (frame.value.parentPid !== process.ppid) { void close(); return }
    pool = new RuntimePool({ ...frame.value.capacity, writers: new LinuxWriterLocks() })
    server = new RuntimeExecutorServer(channel, runtimeRoute(frame.route), frame.value.capacity,
      value => new FixtureMount(pool!, value as Boot), () => { void close() }, () => { (globalThis as { gc?: () => void }).gc?.(); return pool!.sample() })
  }
  channel.receive(message)
})
