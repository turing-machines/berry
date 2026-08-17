import { GoogleGenAI, Modality, StartSensitivity } from "@google/genai"
import type { LiveConnectConfig, LiveServerMessage } from "@google/genai"
import { fault } from "../../../core/fault.ts"
import { isJsonObject } from "../../../core/json.ts"
import type { Log } from "../../../ports/log.ts"
import { SILENT } from "../../../ports/log.ts"
import type {
  LiveByteEvent,
  LiveWire,
  Model,
  ModelCard,
  ModelConfig,
  ModelContext,
  ModelEvent,
  ModelUsage,
  ProjectedPart,
  WindowMessage,
} from "../../../ports/model.ts"
import { MODEL_REJECTED } from "../../../ports/model.ts"
import type { ProviderSheet } from "../catalog.ts"

/**
 * The Gemini Live dialect (§10.21) — the live wire over Google's
 * realtime API, behind the one LiveWire port: a model turn is a PASS
 * (`turn` delivers the context's fresh tail and streams one settled
 * vendor answer as ordinary ModelEvents), the byte plane runs beside
 * it. The official SDK owns socket, auth, framing and keepalive;
 * `connect` is injected so every mapping proves offline.
 *
 * This rendering distills THREE battle-tested implementations of this
 * wire (prev_berry, berry-old-2, ratchet-machine) plus a raw dump of
 * the live protocol. The laws they agree on:
 *
 *  - THE WINDOW: a vendor turn opens with its first output signal and
 *    closes at `turnComplete` — the audio ITEM spans that window, and
 *    a barge-in `cut` silences the whole item's remaining frames (no
 *    truncate API: the vendor keeps its own belief).
 *  - THE SEAM: `generationComplete` ends one ANSWER inside the window
 *    — the next words are a NEW utterance ("two answers glued
 *    seamless" is the recorded scar of ignoring it). Here the seam IS
 *    the record boundary: one generation, one pass turn, one block.
 *    The dump confirms the text completes BEFORE generationComplete;
 *    turnComplete trails by seconds (the realtime playback window).
 *  - WORLD BEFORE AGENT: input transcription gathers and flushes the
 *    moment the model starts responding — arrival order is meaning; a
 *    short quiet flushes an utterance the model lets hang (400 ms, an
 *    answer-provoking delivery covers the truly unanswered).
 *  - `Transcription.finished` never arrives in the field; no timer
 *    ever cuts a LIVING answer.
 *  - Tool answers wear the VENDOR's identity: the name always, the id
 *    only when the vendor minted one — an invented id is a rejected
 *    response, and a rejected response hangs the session. A barge-in
 *    may REVOKE pending calls; a revoked call is never answered but
 *    keeps its place, so order-pairing (§10.16) cannot shift.
 *  - THE WIRE IS MORTAL, THE SESSION IS NOT: resumption handles flow
 *    from the first dial; `goAway` rotates to a fresh wire resumed
 *    from the handle, swapped in place — every callback is gated on
 *    being the active wire's own, and the old wire's open turn folds
 *    first.
 *  - A rejected send is SAID, never swallowed (a dropped tool
 *    response once left the session waiting forever).
 *  - A text part on the audio wire is a leak (stray JSON after tool
 *    responses, duplicates of the transcription) — the spoken word
 *    has ONE witness: outputTranscription.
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
// Input increments that arrive while a turn holds open would otherwise
// wait for its close — a short quiet after the last increment flushes
// the utterance whole (the three implementations' shared value).
const HEARD_QUIET_MS = 400
// A pass that asked nothing and received nothing re-provokes once
// after this bound; flowing AUDIO holds the wall (a replay mid-answer
// once made the vendor barge in on itself).
const VENDOR_QUIET_MS = 2500
// A generation that emitted tool calls closes fast so settlement can
// dispatch them.
const CALL_SETTLE_MS = 300
// THE FALSE-START GRACE. The audible cancel-restart class had TWO
// roots: this machine once re-delivered the caller's own transcript
// ENVELOPE mid-answer (the vendor read the unmatched witness as fresh
// input and barged in on its own just-started answer ~380 ms later,
// deterministically, every exchange — cured at the renderer: the wire
// speaks words, so the witness matches and nothing re-sends), and the
// field also documents live preview models cancelling just-started
// answers on their own, with VAD config ignored wholesale. The grace
// is the ARMOR that outlives both: a generation is TENTATIVE until it
// survives it (or completes) — a cancelled false start dies
// UNRECORDED and UNHEARD (the item plane holds its sound the same
// grace), so no stutter can reach a speaker whatever the vendor does.
// Sized for the vendor-side class alone — the machine's own echo is
// cured, and a full live call has since run with zero cancels.
const GRACE_MS = 300
// The input coalescer: bytes gather to ~60 ms per message.
const INPUT_BATCH_BYTES = Math.round((INPUT_RATE * 60) / 1000) * 2
// The self-echo window: pending witnesses a delivery may consume.
const RECENT_TRANSCRIPTS = 8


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
  // §17.1's SECOND family: the TYPELESS leaf. The one value dialect
  // deliberately omits `type` (a value is literal content, a block id
  // or a standing key — the reader decides), but the live vendor's
  // function calling refuses an untyped call SILENTLY: the model
  // shaped a nested object for sys_send's value, the vendor rejected
  // the call before it ever reached this wire, and the record showed
  // an answer apologizing for a tool call that never existed. Every
  // absorbed schema names a concrete type — containers by their
  // shape, everything else the value dialect's own string form.
  if (out["type"] === undefined) {
    const first = Array.isArray(out["enum"]) ? (out["enum"] as unknown[])[0] : undefined
    out["type"] =
      out["properties"] !== undefined ? "object"
      : out["items"] !== undefined ? "array"
      : typeof first === "number" ? "number"
      : typeof first === "boolean" ? "boolean"
      : "string"
  }
  return out
}

/** THE WIRE SPEAKS WORDS, NOT ENVELOPES: a delivery projection wraps
 * the sent message in a reference envelope ({block, nature, parts});
 * the live wire renders the WORDS inside it. The envelope re-sent
 * verbatim never matched its ASR witness, so every settled transcript
 * went back to the vendor as fresh input MID-ANSWER — read as a
 * barge-in, it cancelled the just-started answer ~380 ms in,
 * deterministically, every exchange: the entire audible false-start
 * class was this machine's own echo. */
export const envelopeText = (value: unknown): string | undefined => {
  if (!isJsonObject(value) || value["block"] === undefined || !Array.isArray(value["parts"])) return undefined
  const texts = value["parts"].flatMap((part) => (isJsonObject(part) && part["kind"] === "text" && typeof part["text"] === "string" ? [part["text"]] : []))
  if (texts.length === 0) return undefined
  const joined = texts.join("\n")
  // §7.5 at the live wire: WHO SPEAKS IS PART OF THE WORDS. A
  // spawner's answer once crossed as bare user text and the line took
  // the machine's own words for the caller's — appointing itself a
  // translator and volleying every answer back as "the user said…",
  // an echo carousel with nobody building anything. The caller's own
  // transcripts stay unmarked; only a foreign head's delivery wears
  // its source.
  const from = value["from"]
  return typeof from === "string" ? `[message from ${from} — the machine's side, not the caller]: ${joined}` : joined
}

const renderParts = (parts: readonly ProjectedPart[]): string =>
  parts
    .map((part) => {
      if (part.kind === "text") return part.text
      if (part.kind === "json") return envelopeText(part.value) ?? JSON.stringify(part.value)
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

/** One GENERATION as the pass reads it — born WITH content, so an
 * empty turn is unrepresentable. TENTATIVE until it outlives the
 * false-start grace or completes: the vendor cancels and restarts
 * just-started answers on its own echo. */
type TurnRecord = { events: ModelEvent[]; done: boolean; tentative: boolean; said: string }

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

export type GeminiLiveConfig = Readonly<{
  apiKey: string
  /** §10.22: the provider's catalog sheet (catalog/gemini.yaml) —
   * which families are live; absent, no model is. */
  sheet?: ProviderSheet
  log?: Log
  connect?: GeminiConnect
  /** The replay wall (tests compress it); default VENDOR_QUIET_MS. */
  quietMs?: number
  /** The heard-quiet flush (tests compress it); default HEARD_QUIET_MS. */
  heardMs?: number
  /** The false-start grace (tests compress it); default GRACE_MS. */
  graceMs?: number
}>

export class GeminiLive implements Model {
  private readonly apiKey: string
  private readonly sheet: ProviderSheet | undefined
  private readonly log: Log
  private readonly dial: GeminiConnect
  private readonly quietMs: number
  private readonly heardMs: number
  private readonly graceMs: number

  constructor(config: GeminiLiveConfig) {
    this.apiKey = config.apiKey
    this.sheet = config.sheet
    this.log = config.log ?? SILENT
    this.dial = config.connect ?? sdkConnect
    this.quietMs = config.quietMs ?? VENDOR_QUIET_MS
    this.heardMs = config.heardMs ?? HEARD_QUIET_MS
    this.graceMs = config.graceMs ?? GRACE_MS
  }

  // eslint-disable-next-line require-yield -- the refusal IS the answer
  async *generate(): AsyncIterable<ModelEvent> {
    // §10.13: deterministic from the first strike.
    throw fault(MODEL_REJECTED, {
      expected: "the gemini live dialect steps through its WIRE (§10.21) — a live head's pass rides wire.turn; a chat head selects a chat provider through model/config",
    })
  }

  /** §10.22: the sheet's card (catalog/gemini.yaml) — a live family
   * reads and speaks bytes, and `live: true` states its stepping
   * nature; an unknown model has no card, so it is neither live nor
   * sighted (docs/LIVE.md: the door follows the modality). */
  async card(ref: Readonly<{ provider: string; model: string }>): Promise<ModelCard | undefined> {
    return this.sheet?.card(ref.model)
  }

  async live(config: ModelConfig, context: ModelContext, signal: AbortSignal): Promise<LiveWire> {
    const quiet = this.quietMs
    const heardQuiet = this.heardMs
    const grace = this.graceMs
    const params = isJsonObject(config.params) ? config.params : {}
    const language = typeof params["language"] === "string" ? params["language"] : undefined
    const voiceName = typeof params["voice"] === "string" ? params["voice"] : undefined
    const system = renderParts(context.system)
    // The head's own filtered table, frozen at session open (the
    // vendor's law — a standing session renegotiates nothing), every
    // schema rendered into the vendor's subset (the silent-hang class).
    const declarations = context.tools.map((tool) => ({ name: tool.name, description: tool.description, parameters: vendorSchema(tool.input) }))
    // The caller's language pins BOTH planes (SDK-declared fields):
    // transcription languageCodes hint the ASR, speechConfig
    // languageCode sets the synthesis — unpinned, the per-utterance
    // auto-detect once read one Russian caller as Japanese, then
    // Spanish, and the model answered in what it "heard".
    const speechConfig = {
      ...(voiceName === undefined ? {} : { voiceConfig: { prebuiltVoiceConfig: { voiceName } } }),
      ...(language === undefined ? {} : { languageCode: language }),
    }
    const wireConfig: LiveConnectConfig = {
      responseModalities: [Modality.AUDIO],
      inputAudioTranscription: language === undefined ? {} : { languageCodes: [language] },
      outputAudioTranscription: {},
      // The vendor's default start sensitivity is HIGH — near-noise
      // once read as barge-in cancelled flowing answers. Pinned LOW;
      // end sensitivity stays at the vendor's default (a LOW end
      // commits the caller's turn LATER — pure latency on every
      // exchange for a cause that turned out to be this machine's own
      // echo, cured at the renderer).
      realtimeInputConfig: { automaticActivityDetection: { startOfSpeechSensitivity: StartSensitivity.START_SENSITIVITY_LOW } },
      sessionResumption: {},
      systemInstruction: { parts: [{ text: system }] },
      ...(Object.keys(speechConfig).length === 0 ? {} : { speechConfig }),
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

    // ── THE GENERATION PLANE (what passes read). One open generation,
    // born with its first content event, closed by the vendor's own
    // seam — `generationComplete` (the answer's text is complete by
    // then), `interrupted`, or the call-settle. No timer ever cuts a
    // living answer.
    const turns: TurnRecord[] = []
    let open: TurnRecord | undefined
    let callTimer: ReturnType<typeof setTimeout> | undefined
    let turnWaiter: (() => void) | undefined
    const wakeTurn = (): void => {
      const wake = turnWaiter
      turnWaiter = undefined
      wake?.()
    }
    const closeGeneration = (): void => {
      if (callTimer !== undefined) clearTimeout(callTimer)
      callTimer = undefined
      if (open === undefined) return
      trace("generation closed", { text: open.said.slice(0, 160) })
      open.tentative = false // a completed answer is real however young
      open.done = true
      open = undefined
      wakeTurn()
    }
    const feed = (event: ModelEvent): void => {
      if (open === undefined) {
        const born: TurnRecord = { events: [], done: false, tentative: true, said: "" }
        open = born
        turns.push(born)
        flushHeard() // WORLD BEFORE AGENT: the answer names the utterance's end
        // The false-start grace: a generation the vendor cancels this
        // young dies unrecorded; one that outlives it streams.
        const settle = setTimeout(() => {
          if (!born.done) {
            born.tentative = false
            wakeTurn()
          }
        }, grace)
        settle.unref?.()
      }
      open.events.push(event)
      if (event.kind === "text") open.said += event.delta
      wakeTurn()
    }

    // ── THE HEARD PLANE: input transcription gathers; the flush is the
    // one witness road (the answer's opening, or the heard-quiet).
    let heardBuf = ""
    let heardTimer: ReturnType<typeof setTimeout> | undefined
    const recent: string[] = []
    const flushHeard = (): void => {
      if (heardTimer !== undefined) clearTimeout(heardTimer)
      heardTimer = undefined
      const said = heardBuf.trim()
      heardBuf = ""
      if (said === "") return
      recent.push(said)
      while (recent.length > RECENT_TRANSCRIPTS) recent.shift()
      trace("heard settled", { text: said })
      bytes.push({ kind: "transcript", text: said })
    }

    // ── THE ITEM PLANE: one item per vendor turn WINDOW (open → the
    // window's turnComplete); a barge-in cut silences the whole item.
    // A YOUNG ITEM IS UNHEARD: its first grace of sound holds here and
    // releases on generationComplete (real however young) or on
    // outliving the grace — ONE clock, ONE fate with the record's
    // tentative generation, so a vendor false start dies silent
    // instead of stuttering out of the speaker before its discard.
    let items = 0
    let item: string | null = null
    const cut = new Set<string>()
    let hold: Uint8Array[] | null = null
    let holdTimer: ReturnType<typeof setTimeout> | undefined
    /** The hold ends either way — released to the door or discarded
     * with the false start; the grace clock stops with it. */
    const settleHeld = (release: boolean): void => {
      if (holdTimer !== undefined) clearTimeout(holdTimer)
      holdTimer = undefined
      const pending = hold
      hold = null
      if (!release || pending === null || item === null || cut.has(item)) return
      const name = item
      for (const data of pending) bytes.push({ kind: "chunk", item: name, bytes: data })
    }
    const openItem = (): string => {
      if (item === null) {
        items += 1
        item = `t${items}`
        hold = []
        holdTimer = setTimeout(() => settleHeld(true), grace)
        holdTimer.unref?.()
      }
      return item
    }
    // Vendor calls in emission order — results pair back by ORDER; a
    // revoked call keeps its PLACE (order must not shift) but is never
    // answered. The vendor's identity rides the answer: the name
    // always, the id only when the vendor minted one.
    const pendingCalls: { id?: string; name: string; revoked?: true }[] = []
    let callIndex = 0

    // ── THE PROVIDER'S WORD ON SPEND (§10.20): every usageMetadata the
    // wire states accumulates here and drains into the NEXT pass's end
    // event — the pass that consumed the answers pays for them. A
    // silently vanished channel is a lie by the chat fold's own law;
    // this adapter once ended every live turn `{usage: null}` and the
    // meter gauged the whole modality as free.
    const spent = { input: 0, output: 0, reasoning: null as number | null, seen: false }
    const foldUsage = (metadata: Record<string, unknown> | undefined): void => {
      if (metadata === undefined || metadata === null) return
      const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0)
      spent.input += count(metadata["promptTokenCount"])
      spent.output += count(metadata["responseTokenCount"])
      if (typeof metadata["thoughtsTokenCount"] === "number") spent.reasoning = (spent.reasoning ?? 0) + count(metadata["thoughtsTokenCount"])
      spent.seen = true
    }
    /** Drained per pass: reported the moment the stream ends, then the
     * counter starts the next pass at zero. */
    const drainUsage = (): ModelUsage | null => {
      if (!spent.seen) return null
      const usage: ModelUsage = { input: spent.input, output: spent.output, reasoning: spent.reasoning }
      spent.input = 0
      spent.output = 0
      spent.reasoning = null
      spent.seen = false
      return usage
    }

    // THE WIRE SPEAKS IN THE LOG: every vendor message and every act
    // of this dialect lands on the model.gemini debug channel — when
    // speech and record disagree, the disagreement is READ here, never
    // guessed at ("if the provider said it, we write it").
    const trace = (what: string, detail: Record<string, unknown>): void => this.log.debug(what, detail)
    const onMessage = (m: LiveServerMessage): void => {
      if (closed) return
      const held = m as Record<string, any>
      {
        // THE FULL TRACE: the vendor's message VERBATIM (audio payloads
        // reduced to byte counts) — barge-ins, the caller's words, tool
        // asks, every flag; nothing summarized away.
        const clone = JSON.parse(JSON.stringify(held)) as Record<string, any>
        const parts = clone["serverContent"]?.modelTurn?.parts
        if (Array.isArray(parts)) {
          for (const part of parts) {
            if (typeof part?.inlineData?.data === "string") part.inlineData.data = `<${Buffer.from(part.inlineData.data, "base64").length}B>`
          }
        }
        if (clone["sessionResumptionUpdate"] == null) trace("wire", clone)
      }
      // Usage is read FIRST: it may ride any message shape (a toolCall,
      // a serverContent tail) and the early returns below must not
      // drop the provider's stated spend.
      foldUsage(held["usageMetadata"])
      const resumption = held["sessionResumptionUpdate"]
      if (resumption != null) {
        if (resumption.resumable === true && typeof resumption.newHandle === "string" && resumption.newHandle !== "") handle = resumption.newHandle
        return
      }
      if (held["goAway"] != null) {
        void rotate()
        return
      }
      // A tool ask rides top-level, outside serverContent.
      const calls = held["toolCall"]?.functionCalls
      if (Array.isArray(calls)) {
        for (const call of calls) {
          pendingCalls.push({ ...(call.id === undefined ? {} : { id: String(call.id) }), name: String(call.name ?? "") })
          feed({ kind: "call", index: callIndex, tool: String(call.name ?? ""), inputDelta: JSON.stringify(call.args ?? {}), tokens: 0 })
          callIndex += 1
        }
        // Calls emitted and the vendor waits: close the generation
        // shortly so settlement can dispatch them.
        if (callTimer !== undefined) clearTimeout(callTimer)
        callTimer = setTimeout(closeGeneration, CALL_SETTLE_MS)
        callTimer.unref?.()
        return
      }
      const revoked = held["toolCallCancellation"]?.ids
      if (Array.isArray(revoked)) {
        for (const id of revoked) {
          const at = pendingCalls.find((held) => held.id === String(id))
          if (at !== undefined) at.revoked = true
        }
        return
      }
      const content: any = held["serverContent"]
      if (content == null) return
      const heard = content.inputTranscription
      if (typeof heard?.text === "string" && heard.text !== "") {
        heardBuf += heard.text
        if (heardTimer !== undefined) clearTimeout(heardTimer)
        heardTimer = setTimeout(flushHeard, heardQuiet)
        heardTimer.unref?.()
      }
      for (const part of content.modelTurn?.parts ?? []) {
        if (typeof part.inlineData?.data !== "string") continue // a text part on the audio wire is a leak, never speech
        const name = openItem()
        if (!cut.has(name)) {
          const data = unb64(part.inlineData.data)
          if (hold !== null) hold.push(data)
          else bytes.push({ kind: "chunk", item: name, bytes: data })
        }
        // AUDIO IS THE EARLIEST ANSWER: transcription trails the sound
        // by seconds — every chunk wakes the waiting pass, holding the
        // replay wall (a replay fired mid-answer once made the vendor
        // cut its own voice and start the same answer over).
        wakeTurn()
      }
      const spoken = content.outputTranscription
      if (typeof spoken?.text === "string" && spoken.text !== "") feed({ kind: "text", delta: spoken.text })
      if (content.generationComplete === true) {
        // THE SEAM: one answer ended — the next words are a NEW
        // utterance and a NEW record block ("two answers glued
        // seamless" is the scar of ignoring this). A completed answer
        // is real however young: its held sound releases now.
        settleHeld(true)
        closeGeneration()
      }
      if (content.interrupted === true) {
        // Barge-in (server VAD): the flowing item is cut whole — its
        // remaining frames drop here. A TENTATIVE generation (the
        // vendor cancelling its own just-started answer on speaker
        // echo, restarted whole a breath later) dies UNRECORDED; a
        // seasoned one stands truncated — the caller really heard it.
        if (item !== null && !cut.has(item)) {
          if (hold !== null) {
            // Young: the door never heard it — the false start dies
            // SILENT, and no cut rides out for sound nobody received.
            trace("false start muted", { chunks: hold.length })
            settleHeld(false)
            cut.add(item)
          } else {
            cut.add(item)
            bytes.push({ kind: "cut", item })
          }
        }
        if (open !== undefined && open.tentative) {
          trace("false start discarded", { text: open.said.slice(0, 160) })
          const at = turns.indexOf(open)
          if (at >= 0) turns.splice(at, 1)
          if (callTimer !== undefined) clearTimeout(callTimer)
          callTimer = undefined
          open = undefined
          wakeTurn()
        } else {
          closeGeneration()
        }
      }
      if (content.turnComplete === true) {
        settleHeld(true) // a window closed uncancelled must sound, however young
        item = null // the window closed; the next output opens a fresh item
        flushHeard() // a pure-world turn (no model output) still witnesses
        closeGeneration() // trails generation by seconds — a straggler seam is harmless
      }
    }

    // ── the active vendor wire; rotation swaps it invisibly. Every
    // callback is gated on being the active wire's own — a superseded
    // wire's stragglers never speak.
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
        flushHeard() // the old wire's open turn folds first
        closeGeneration()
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

    // A rejected send is SAID, never swallowed: a silently dropped tool
    // response leaves the session waiting forever.
    const safely = (act: () => void): void => {
      try {
        act()
      } catch (error) {
        if (!closed) bytes.push({ kind: "fault", message: String((error as { message?: string })?.message ?? error) })
      }
    }

    // ── the input coalescer: frames gather to one message per ~60 ms.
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

    // ── the turn plane's freshness: `seenTip` is the last window
    // message id the previous pass delivered — fresh content is
    // everything after it; the FIRST pass delivers the whole window
    // (the session was opened bare).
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
      const abort = (): void => {
        events.end()
        // The pass consumer has gone, but the producer may be parked
        // on vendor progress. Wake that wait too: an orphaned waiter
        // once survived interruption and the next pass overwrote the
        // one wake slot, leaving the old turn task alive forever.
        wakeTurn()
      }
      void (async () => {
        // 1. Answer pending vendor calls from the trailing results — BY
        // EMISSION ORDER (§10.16: provider ids stay transient here). A
        // revoked call consumes its result but sends nothing.
        const tail = freshTail(turnContext.window)
        const results = tail.filter((entry) => "message" in entry && entry.message.role === "tool_result")
        let provoked = false
        if (pendingCalls.length > 0 && results.length > 0) {
          const answered = pendingCalls.splice(0, results.length)
          const responses = answered.flatMap((held, at) => {
            if (held.revoked === true) return []
            const result = results[at]!
            const rendered = "rendered" in result ? result.rendered : null
            return [{ ...(held.id === undefined ? {} : { id: held.id }), name: held.name, response: { output: JSON.stringify(rendered) } }]
          })
          if (responses.length > 0) {
            provoked = true
            safely(() => active?.sendToolResponse?.({ functionResponses: responses }))
          }
        }
        // 2. Deliver the fresh content — the USER side alone: the
        // session's own words and calls are ITS state already, and its
        // own ASR witnesses come back CONSUMED (an occurrence, never a
        // standing text filter), not re-sent. Should the answer a
        // witness rode in on never materialize, it replays once below.
        const fresh = tail.map(renderMessage).filter((held): held is RenderedTurn => held !== undefined && held.role === "user")
        const spoken: RenderedTurn[] = []
        const witnesses: RenderedTurn[] = []
        for (const held of fresh) {
          const at = recent.indexOf(held.text.trim())
          if (at < 0) spoken.push(held)
          else {
            recent.splice(at, 1)
            witnesses.push(held)
          }
        }
        if (spoken.length > 0 || witnesses.length > 0) trace("pass delivery", { spoken: spoken.map((h) => h.text.slice(0, 60)), witnesses: witnesses.map((h) => h.text.slice(0, 60)) })
        if (spoken.length > 0) {
          provoked = true
          safely(() => active?.sendClientContent({ turns: spoken.map((held) => ({ role: held.role, parts: [{ text: held.text }] })), turnComplete: true }))
        }
        seenTip = turnContext.window.at(-1)?.id as string | undefined
        // 3. Stream every SETTLED generation and stop before the living
        // one — a buffered leftover once shifted every later pair by
        // one. An answer already flowing is awaited unbounded; a pass
        // that asked nothing and received nothing replays its witness
        // ONCE after the wall (a dead-bare answer must not hang the
        // pass forever).
        let replayed = false
        let yielded = 0
        for (;;) {
          if (turnSignal.aborted || ended) break
          const ready = turns[0]
          if (ready !== undefined && (ready.done || (!ready.tentative && ready.events.length > 0))) {
            while (ready.events.length > 0) {
              events.push(ready.events.shift()!)
              yielded += 1
            }
            if (ready.done) {
              turns.shift()
              if (turns[0]?.done !== true) break
            }
            continue
          }
          const waited = await new Promise<boolean>((resolve) => {
            let wall: ReturnType<typeof setTimeout> | undefined
            let settled = false
            const finish = (value: boolean): void => {
              if (settled) return
              settled = true
              if (wall !== undefined) clearTimeout(wall)
              if (turnWaiter === wake) turnWaiter = undefined
              resolve(value)
            }
            const wake = (): void => finish(true)
            turnWaiter = wake
            if (turnSignal.aborted || ended) {
              finish(true)
              return
            }
            // Only a FLOWING generation waits unbounded here — the
            // machine's silence walls own a flowing stream's death
            // (§10.11). Everything else gets the quiet wall: a vendor
            // owes no generation for a toolResponse it has already
            // answered in advance, and an unbounded wait on that
            // lawful silence once spun a line's "generating" forever.
            if (yielded > 0) return
            wall = setTimeout(() => finish(false), quiet)
            wall.unref?.()
          })
          if (!waited) {
            if (!replayed && yielded === 0 && witnesses.length > 0) {
              replayed = true
              trace("witness replay", { witnesses: witnesses.map((h) => h.text.slice(0, 60)) })
              safely(() => active?.sendClientContent({ turns: witnesses.map((held) => ({ role: held.role, parts: [{ text: held.text }] })), turnComplete: true }))
              continue
            }
            // The vendor's answer is SILENCE — a lawful ending; the
            // turn ends empty and the machine rests the run (§10.12
            // refined). A late generation still lands: it queues on
            // the standing wire and the next pass streams it.
            break
          }
        }
        events.push({ kind: "end", carry: null, usage: drainUsage() })
        events.end()
        turnSignal.removeEventListener("abort", abort)
      })().catch(() => events.end())
      turnSignal.addEventListener("abort", abort, { once: true })
      return events.iterable
    }

    this.log.info("live session open", { model: config.model.model, language: language ?? "auto-detect (UNPINNED — set BERRY_LIVE_LANGUAGE)", vad: "start-sensitivity-low" })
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
