import { GoogleGenAI, Modality } from "@google/genai"
import type { LiveConnectConfig, LiveServerMessage } from "@google/genai"
import { fault } from "../../../core/fault.ts"
import { isJsonObject } from "../../../core/json.ts"
import type { Log } from "../../../ports/log.ts"
import { SILENT } from "../../../ports/log.ts"
import type {
  LiveByteEvent,
  LiveWire,
  Model,
  ModelConfig,
  ModelContext,
  ModelEvent,
  ProjectedPart,
  WindowMessage,
} from "../../../ports/model.ts"
import { MODEL_REJECTED } from "../../../ports/model.ts"

/**
 * The Gemini Live dialect (§10.21) — the live wire over Google's
 * realtime API. ONE stepping mechanism: a model turn is a PASS — the
 * wire's `turn` delivers the context's fresh tail into the standing
 * session and yields the provoked (or buffered) vendor turn as
 * ordinary ModelEvents; the byte plane runs beside it. The official
 * SDK owns socket, auth, framing and keepalive; `connect` is injected
 * so every mapping proves offline against a scripted session.
 *
 * The dialect's gaps, stated honestly at this seam:
 *  - no item ids on the wire: the dialect mints one item per vendor
 *    turn (t1, t2, …) — every byte chunk wears it;
 *  - no truncate API: a cut stops the item HERE; the vendor keeps its
 *    own belief;
 *  - transcription arrives incrementally, both directions: input
 *    settles on a quiet timer into byte-plane transcripts, output
 *    rides the TURN as text deltas;
 *  - the vendor session is mortal: resumption handles flow from the
 *    first connect and a goAway rotates the wire invisibly;
 *  - the tool table freezes at session open (the vendor's own law):
 *    turn-time table changes do not reach a standing session;
 *  - tool calls pair to their results BY EMISSION ORDER on the next
 *    turn — provider-minted ids stay transient adapter state (§10.16);
 *  - the session already HEARD what it transcribed: a fresh delivery
 *    whose text equals a recent input transcript is the machine's own
 *    witness coming back, and is not re-sent as text.
 */

/** The minimal live-session surface the dialect drives (the SDK satisfies it). */
export type GeminiSession = {
  sendClientContent(params: { turns?: unknown; turnComplete?: boolean }): void
  sendRealtimeInput(params: { audio?: { data: string; mimeType: string }; text?: string; audioStreamEnd?: boolean }): void
  sendToolResponse?(params: { functionResponses: readonly { id?: string; name?: string; response: Record<string, unknown> }[] }): void
  close(): void
}

/** Opens a live session — the real SDK by default, a script under test. */
export type GeminiConnect = (params: {
  apiKey: string
  model: string
  config: LiveConnectConfig
  callbacks: {
    onopen?: () => void
    onmessage: (m: LiveServerMessage) => void
    onerror?: (e: unknown) => void
    onclose?: (e: unknown) => void
  }
}) => Promise<GeminiSession>

// The dialect's PCM16 physics: 16 kHz input stream, 24 kHz output.
const INPUT_RATE = 16000
const OUTPUT_RATE = 24000
// Input transcription increments settle on a short quiet.
const INPUT_SETTLE_MS = 400
// A vendor turn that emitted tool calls and went quiet is awaiting
// their results — the pass must end so settlement can dispatch.
const CALL_SETTLE_MS = 300
// The input coalescer: bytes gather to ~60 ms per message.
const INPUT_BATCH_BYTES = Math.round((INPUT_RATE * 60) / 1000) * 2
// The self-echo window: recent input transcripts a delivery may equal.
const RECENT_TRANSCRIPTS = 8

/** §10.5: the zoo — live models stream bytes and words. Two vendor
 * families speak the Live API (`bidiGenerateContent`): the `-live`
 * line and the `native-audio` line — verified against the provider's
 * own model listing 2026-08-16. */
const ZOO: readonly (readonly [RegExp, readonly string[]])[] = [[/-live|native-audio/, ["audio/*", "text/*"]]]

const b64 = (data: Uint8Array) => Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("base64")
const unb64 = (text: string) => new Uint8Array(Buffer.from(text, "base64"))

const sdkConnect: GeminiConnect = async ({ apiKey, model, config, callbacks }) =>
  (await new GoogleGenAI({ apiKey }).live.connect({ model, config, callbacks })) as unknown as GeminiSession

/** §17.1: the vendor's declaration schema is a NARROW OpenAPI subset,
 * and an unsupported keyword HANGS the connect handshake SILENTLY
 * (witnessed live: one `const` in a systool's schema froze
 * live.connect forever — no error, no close, no open). The absorber
 * renders every declaration into the supported subset: `const`
 * becomes a one-value `enum`, and everything outside the whitelist
 * (type, description, enum, items, properties, required) drops. */
const vendorSchema = (schema: unknown): Record<string, unknown> => {
  if (!isJsonObject(schema)) return {}
  const out: Record<string, unknown> = {}
  if (typeof schema["type"] === "string") out["type"] = schema["type"]
  if (typeof schema["description"] === "string") out["description"] = schema["description"]
  if (schema["const"] !== undefined) {
    out["enum"] = [schema["const"]]
    if (out["type"] === undefined && typeof schema["const"] === "string") out["type"] = "string"
  } else if (Array.isArray(schema["enum"])) {
    out["enum"] = schema["enum"]
  }
  if (isJsonObject(schema["items"])) out["items"] = vendorSchema(schema["items"])
  if (isJsonObject(schema["properties"])) {
    out["properties"] = Object.fromEntries(Object.entries(schema["properties"]).map(([name, held]) => [name, vendorSchema(held)]))
  }
  if (Array.isArray(schema["required"])) out["required"] = schema["required"]
  return out
}

const renderParts = (parts: readonly ProjectedPart[]): string =>
  parts
    .map((part) => {
      if (part.kind === "text") return part.text
      if (part.kind === "json") return JSON.stringify(part.value)
      if (part.kind === "media") return `[media ${part.mediaType}${part.name === undefined ? "" : ` ${part.name}`}]`
      return `[block ${part.block}]`
    })
    .join("\n")

type RenderedTurn = Readonly<{ role: "user" | "model"; text: string }>

const renderMessage = (entry: WindowMessage): RenderedTurn | undefined => {
  const message = entry.message
  if ("parts" in message) {
    const text = renderParts("projected" in entry ? entry.projected : message.parts)
    if (text.trim() === "") return undefined
    return { role: message.role === "assistant" ? "model" : "user", text }
  }
  if (message.role === "tool_call") return { role: "model", text: `[called ${message.tool}: ${JSON.stringify(message.input)}]` }
  return undefined // tool results pair by order through sendToolResponse, never as prose
}

/** One vendor turn as the pass will read it. */
type TurnRecord = { events: ModelEvent[]; calls: number; done: boolean }

/** A single-consumer push queue ending exactly once. */
class Queue<T> {
  private held: T[] = []
  private waiting: ((r: IteratorResult<T>) => void) | undefined
  private ended = false
  push(value: T): void {
    if (this.ended) return
    if (this.waiting !== undefined) {
      const wake = this.waiting
      this.waiting = undefined
      wake({ value, done: false })
      return
    }
    this.held.push(value)
  }
  end(): void {
    this.ended = true
    if (this.waiting !== undefined) {
      const wake = this.waiting
      this.waiting = undefined
      wake({ value: undefined as never, done: true })
    }
  }
  get iterable(): AsyncIterable<T> {
    return {
      [Symbol.asyncIterator]: () => ({
        next: (): Promise<IteratorResult<T>> => {
          const held = this.held.shift()
          if (held !== undefined) return Promise.resolve({ value: held, done: false })
          if (this.ended) return Promise.resolve({ value: undefined as never, done: true })
          return new Promise((resolve) => {
            this.waiting = resolve
          })
        },
      }),
    }
  }
}

export type GeminiLiveConfig = Readonly<{ apiKey: string; log?: Log; connect?: GeminiConnect }>

export class GeminiLive implements Model {
  private readonly apiKey: string
  private readonly log: Log
  private readonly dial: GeminiConnect

  constructor(config: GeminiLiveConfig) {
    this.apiKey = config.apiKey
    this.log = config.log ?? SILENT
    this.dial = config.connect ?? sdkConnect
  }

  // eslint-disable-next-line require-yield -- the refusal IS the answer
  async *generate(): AsyncIterable<ModelEvent> {
    // §10.13: deterministic from the first strike.
    throw fault(MODEL_REJECTED, {
      expected: "the gemini live dialect steps through its WIRE (§10.21) — a live head's pass rides wire.turn; a chat head selects a chat provider through model/config",
    })
  }

  async modalities(ref: Readonly<{ provider: string; model: string }>): Promise<readonly string[]> {
    const id = ref.model.toLowerCase()
    for (const [family, modalities] of ZOO) {
      if (family.test(id)) return modalities
    }
    return []
  }

  /** §10.21: the zoo states which of its models are realtime. */
  async liveCapable(ref: Readonly<{ provider: string; model: string }>): Promise<boolean> {
    return (await this.modalities(ref)).length > 0
  }

  async live(config: ModelConfig, context: ModelContext, signal: AbortSignal): Promise<LiveWire> {
    const params = isJsonObject(config.params) ? config.params : {}
    const language = typeof params["language"] === "string" ? params["language"] : undefined
    const voiceName = typeof params["voice"] === "string" ? params["voice"] : undefined
    const system = renderParts(context.system)
    // The head's own filtered table, frozen at session open (the
    // vendor's law — a standing session renegotiates nothing), every
    // schema rendered into the vendor's subset (the silent-hang class).
    const declarations = context.tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: vendorSchema(tool.input) }))
    const wireConfig: LiveConnectConfig = {
      responseModalities: [Modality.AUDIO],
      inputAudioTranscription: language === undefined ? {} : { languageHints: { languageCodes: [language] } },
      outputAudioTranscription: {},
      sessionResumption: {},
      systemInstruction: { parts: [{ text: system }] },
      ...(voiceName === undefined ? {} : { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } } }),
      ...(declarations.length === 0
        ? {}
        : { tools: [{ functionDeclarations: declarations }] as unknown as NonNullable<LiveConnectConfig["tools"]> }),
    }

    // ── the byte plane out.
    const bytes = new Queue<LiveByteEvent>()
    let closed = false
    let ended = false
    const tellEnd = (cause: string, message?: string): void => {
      if (ended) return
      ended = true
      bytes.push({ kind: "end", cause, ...(message === undefined ? {} : { message }) })
      bytes.end()
      wakeTurn() // a waiting pass must not hang on a dead session
    }

    // ── vendor-turn accounting: buffered turns the passes will read.
    const turns: TurnRecord[] = []
    let open: TurnRecord | undefined
    let item = 0
    let itemName = ""
    const cut = new Set<string>()
    // Vendor calls in emission order — results pair back by ORDER.
    const pendingCalls: { id?: string; name: string }[] = []
    let callIndex = 0
    // A pass may be waiting for turn progress — wake it on any event.
    let turnWaiter: (() => void) | undefined
    const wakeTurn = (): void => {
      const wake = turnWaiter
      turnWaiter = undefined
      wake?.()
    }
    let callSettleTimer: ReturnType<typeof setTimeout> | undefined
    const armCallSettle = (): void => {
      if (callSettleTimer !== undefined) clearTimeout(callSettleTimer)
      callSettleTimer = setTimeout(() => {
        // Calls emitted, vendor quiet: the turn awaits results — end
        // the pass so settlement can dispatch them.
        if (open !== undefined && open.calls > 0 && !open.done) {
          open.done = true
          open = undefined
          wakeTurn()
        }
      }, CALL_SETTLE_MS)
      callSettleTimer.unref?.()
    }
    const openTurn = (): TurnRecord => {
      if (open !== undefined) return open
      item += 1
      itemName = `t${item}`
      settleInput() // the world's words settle before the model's turn
      open = { events: [], calls: 0, done: false }
      turns.push(open)
      return open
    }
    const closeTurn = (): void => {
      settleInput()
      if (open === undefined) return
      open.done = true
      open = undefined
      wakeTurn()
    }

    // ── input transcription settles into byte-plane transcripts; the
    // recent set lets turn() recognize its own witness coming back.
    let inputBuf = ""
    const recent: string[] = []
    let settleTimer: ReturnType<typeof setTimeout> | undefined
    const settleInput = (): void => {
      if (settleTimer !== undefined) {
        clearTimeout(settleTimer)
        settleTimer = undefined
      }
      const settled = inputBuf.trim()
      inputBuf = ""
      if (settled === "") return
      recent.push(settled)
      while (recent.length > RECENT_TRANSCRIPTS) recent.shift()
      bytes.push({ kind: "transcript", text: settled })
    }

    const onMessage = (m: LiveServerMessage): void => {
      if (closed) return
      const held = m as Record<string, any>
      const resumption = held["sessionResumptionUpdate"]
      if (resumption != null) {
        if (resumption.resumable === true && typeof resumption.newHandle === "string" && resumption.newHandle !== "") handle = resumption.newHandle
        return
      }
      if (held["goAway"] != null) {
        void rotate()
        return
      }
      const calls = held["toolCall"]?.functionCalls
      if (Array.isArray(calls)) {
        const turn = openTurn()
        for (const call of calls) {
          pendingCalls.push({ ...(call.id === undefined ? {} : { id: String(call.id) }), name: String(call.name ?? "") })
          turn.events.push({ kind: "call", index: callIndex, tool: String(call.name ?? ""), inputDelta: JSON.stringify(call.args ?? {}), tokens: 0 })
          turn.calls += 1
          callIndex += 1
        }
        wakeTurn()
        armCallSettle()
        return
      }
      const revoked = held["toolCallCancellation"]?.ids
      if (Array.isArray(revoked)) {
        for (const id of revoked) {
          const at = pendingCalls.findIndex((held) => held.id === String(id))
          if (at >= 0) pendingCalls.splice(at, 1)
        }
        return
      }
      const content: any = held["serverContent"]
      if (content == null) return
      if (typeof content.inputTranscription?.text === "string") {
        inputBuf += content.inputTranscription.text
        if (settleTimer !== undefined) clearTimeout(settleTimer)
        settleTimer = setTimeout(settleInput, INPUT_SETTLE_MS)
        settleTimer.unref?.()
      }
      const parts: any[] = content.modelTurn?.parts ?? []
      if (parts.length > 0 || typeof content.outputTranscription?.text === "string") openTurn()
      for (const part of parts) {
        if (typeof part.inlineData?.data === "string" && !cut.has(itemName)) bytes.push({ kind: "chunk", item: itemName, bytes: unb64(part.inlineData.data) })
        // A text part on a byte wire is a leak, not a transcript.
      }
      if (typeof content.outputTranscription?.text === "string" && open !== undefined) {
        open.events.push({ kind: "text", delta: content.outputTranscription.text })
        wakeTurn()
      }
      if (content.interrupted === true && !cut.has(itemName) && itemName !== "") {
        cut.add(itemName)
        bytes.push({ kind: "cut", item: itemName })
      }
      if (content.turnComplete === true) closeTurn()
    }

    // ── the active vendor wire; rotation swaps it invisibly.
    let active: GeminiSession | null = null
    let rotating = false
    let handle: string | null = null
    const dialWire = async (cfg: LiveConnectConfig): Promise<GeminiSession> => {
      let self: GeminiSession | null = null
      const mine = (): boolean => self !== null && (active === self || active === null)
      self = await this.dial({
        apiKey: this.apiKey,
        model: config.model.model,
        config: cfg,
        callbacks: {
          onmessage: (m) => {
            if (mine()) onMessage(m)
          },
          onerror: (e) => {
            if (!closed && mine()) bytes.push({ kind: "fault", message: e instanceof Error ? e.message : String(e) })
          },
          onclose: (e) => {
            if (mine() && !closed) tellEnd("wire", (e as { reason?: string })?.reason ?? undefined)
          },
        },
      })
      return self
    }
    const rotate = async (): Promise<void> => {
      if (rotating || closed) return
      rotating = true
      try {
        const fresh = await dialWire({ ...wireConfig, sessionResumption: { ...(handle === null ? {} : { handle }) } })
        if (closed) {
          try {
            fresh.close()
          } catch {}
          return
        }
        closeTurn() // the old wire's open turn folds first
        const old = active
        active = fresh
        try {
          old?.close()
        } catch {}
      } catch (error) {
        if (!closed) bytes.push({ kind: "fault", message: `the wire's rotation gave out: ${String((error as { message?: string })?.message ?? error)}` })
      } finally {
        rotating = false
      }
    }

    const session = await dialWire(wireConfig)
    active = session

    const safely = (act: () => void): void => {
      try {
        act()
      } catch (error) {
        if (!closed) bytes.push({ kind: "fault", message: String((error as { message?: string })?.message ?? error) })
      }
    }

    // ── the input coalescer.
    let inputHeld: Uint8Array[] = []
    let inputBytes = 0
    const flushInput = (): void => {
      if (inputBytes === 0) return
      const whole = new Uint8Array(inputBytes)
      let at = 0
      for (const part of inputHeld) {
        whole.set(part, at)
        at += part.byteLength
      }
      inputHeld = []
      inputBytes = 0
      safely(() => active?.sendRealtimeInput({ audio: { data: b64(whole), mimeType: `audio/pcm;rate=${INPUT_RATE}` } }))
    }

    // ── the turn plane: what each pass has already read. `seenTip` is
    // the last window message id the previous pass delivered — fresh
    // content is everything after it; the FIRST pass delivers the
    // whole window (the session was opened bare).
    let seenTip: string | undefined
    const freshTail = (window: readonly WindowMessage[]): readonly WindowMessage[] => {
      if (seenTip === undefined) return window
      const at = window.findIndex((entry) => (entry.id as string) === seenTip)
      return at < 0 ? window : window.slice(at + 1)
    }

    const close = (): void => {
      if (closed) return
      closed = true
      safely(() => active?.close())
      tellEnd("stopped")
    }
    signal.addEventListener("abort", close, { once: true })

    const turn = (turnContext: ModelContext, turnSignal: AbortSignal): AsyncIterable<ModelEvent> => {
      const events = new Queue<ModelEvent>()
      const abort = (): void => events.end()
      void (async () => {
        // 1. Answer pending vendor calls from the trailing results — BY
        // EMISSION ORDER (§10.16: provider ids stay transient here).
        const tail = freshTail(turnContext.window)
        const results = tail.filter((entry) => "message" in entry && entry.message.role === "tool_result")
        if (pendingCalls.length > 0 && results.length > 0) {
          const answered = pendingCalls.splice(0, results.length)
          safely(() =>
            active?.sendToolResponse?.({
              functionResponses: answered.map((held, at) => {
                const result = results[at]!
                const rendered = "rendered" in result ? result.rendered : null
                return { ...(held.id === undefined ? {} : { id: held.id }), name: held.name, response: { output: JSON.stringify(rendered) } }
              }),
            }),
          )
        }
        // 2. Deliver the fresh content — the USER side alone: the
        // session's own words and calls are ITS state already (a
        // model-role re-send duplicates history), and its own ASR
        // witnesses come back skipped (it already HEARD them).
        const spoken = tail
          .map(renderMessage)
          .filter((held): held is RenderedTurn => held !== undefined && held.role === "user")
          .filter((held) => !recent.includes(held.text.trim()))
          
        if (spoken.length > 0)
          safely(() => active?.sendClientContent({ turns: spoken.map((held) => ({ role: held.role, parts: [{ text: held.text }] })), turnComplete: true }))
        seenTip = turnContext.window.at(-1)?.id as string | undefined
        // 3. Yield buffered and flowing turns until a settled boundary.
        for (;;) {
          if (turnSignal.aborted || ended) break
          const ready = turns[0]
          if (ready !== undefined && (ready.done || ready.events.length > 0)) {
            while (ready.events.length > 0) events.push(ready.events.shift()!)
            if (ready.done) {
              turns.shift()
              // Flush every COMPLETED buffered turn into this pass;
              // stop at the settled boundary once nothing more flows.
              if (turns.length === 0 || (!turns[0]!.done && turns[0]!.events.length === 0)) break
            }
            continue
          }
          await new Promise<void>((resolve) => {
            turnWaiter = resolve
            if (turnSignal.aborted || ended) resolve()
          })
        }
        events.push({ kind: "end", carry: null, usage: null })
        events.end()
        turnSignal.removeEventListener("abort", abort)
      })().catch(() => events.end())
      turnSignal.addEventListener("abort", abort, { once: true })
      return events.iterable
    }

    this.log.info("live session open", { model: config.model.model })
    return {
      rate: { input: INPUT_RATE, output: OUTPUT_RATE },
      input: (data) => {
        if (closed) return
        inputHeld.push(data)
        inputBytes += data.byteLength
        if (inputBytes >= INPUT_BATCH_BYTES) flushInput()
      },
      events: bytes.iterable,
      turn,
      close,
    }
  }
}
