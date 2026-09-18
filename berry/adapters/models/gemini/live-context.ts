import type { Content, FunctionResponse, LiveConnectConfig, Part } from "@google/genai"
import { ActivityHandling, Modality, TurnCoverage } from "@google/genai"
import { contextContent, contextInstructions, toolDescription, type AddressFormat, type Context, type ContextMessage, type Continuation, type LiveTurns, type ModalityDefinition } from "../../../model.ts"
import { jsonText, type Json } from "../../../utils/json.ts"
import { parseJson } from "../../../utils/parse-json.cjs"
import { GeminiToolSchema } from "./tool-schema.ts"

export const GEMINI_LIVE_CONTINUATION = "application/vnd.berry.gemini-live+json"
export type NativeCall = Readonly<{ id: string; name: string; args?: Record<string, Json> }>
export type NativeTurn = Readonly<{ session: string; calls: readonly NativeCall[] }>
export const nativeTurn = (message: Extract<ContextMessage, { role: "assistant" }>): NativeTurn | undefined => {
  if (message.continuation?.mediaType !== GEMINI_LIVE_CONTINUATION) return undefined
  const value = parseJson(new TextDecoder().decode(message.continuation.data)) as NativeTurn
  if (typeof value.session !== "string" || !Array.isArray(value.calls) || value.calls.length !== (message.calls?.length ?? 0)
    || value.calls.some(call => typeof call.name !== "string" || !call.name || typeof call.id !== "string" || !call.id)) {
    throw new Error("Gemini continuation does not match its invocation")
  }
  return value
}
export const liveContinuation = (session: string, calls: readonly NativeCall[]): Continuation => ({
  mediaType: GEMINI_LIVE_CONTINUATION, data: new TextEncoder().encode(JSON.stringify({ session, calls })),
})

const messageKey = (message: ContextMessage): string => message.event ?? message.address ?? JSON.stringify(message)
// These are host-enforced, per-admission gauges, not conversation. Gemini has
// no replace-item operation: retaining each old gauge would create a second
// history, while reconnecting for each gauge would interrupt every utterance.
const dialogue = (context: Context): readonly ContextMessage[] => context.messages.filter(message =>
  !(message.role === "user" && "source" in message && message.source === "machine" && "observation" in message && message.observation === true))

/** Disposable native-window projection. A removed prefix or changed tool table
 * requires a fresh SDK session; provider compression cannot silently choose a
 * different memory window from the one Processor compiled. */
export class GeminiLiveContext {
  readonly #format: AddressFormat
  readonly #modalities: ModalityDefinition
  #configuration = ""
  #keys: readonly string[] = []
  #tools = new Map<string, GeminiToolSchema>()

  constructor(format: AddressFormat, modalities: ModalityDefinition) { this.#format = format; this.#modalities = modalities }

  configuration(context: Context, voice: string, maxOutput: number, turns: LiveTurns = "automatic"): LiveConnectConfig {
    this.#tools = new Map(context.tools.map(tool => [tool.name, new GeminiToolSchema(tool.parameters, true)]))
    const config = {
      responseModalities: [Modality.AUDIO], maxOutputTokens: maxOutput,
      historyConfig: { initialHistoryInClientContent: true },
      // Native audio is an ephemeral provider cache. Durable transcripts and
      // addressed recall remain in the Processor's compiled graph window.
      contextWindowCompression: { slidingWindow: {} },
      systemInstruction: contextInstructions(context, this.#format),
      speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
      // Manual turns: the provider's own activity detection is off, so no voice makes it answer; the session's
      // owner names each turn, and the turn is its activity alone: the room's sound replayed inside it, other voices
      // included as context, and nothing heard outside it (a keepalive's silence). The words come from the owner's
      // own transcript then, not the provider's.
      ...(turns === "manual" ? { realtimeInputConfig: { automaticActivityDetection: { disabled: true },
        activityHandling: ActivityHandling.START_OF_ACTIVITY_INTERRUPTS, turnCoverage: TurnCoverage.TURN_INCLUDES_ONLY_ACTIVITY } } : { inputAudioTranscription: {} }),
      outputAudioTranscription: {},
      tools: context.toolChoice === "none" || !context.tools.length ? [] : [{ functionDeclarations: context.tools.map(tool => ({
        name: tool.name, description: toolDescription(tool, context.addresses, this.#format), parameters: this.#tools.get(tool.name)!.schema,
      })) }],
    }
    return config
  }

  arguments(name: string, value: Json): Json {
    const schema = this.#tools.get(name)
    if (!schema) throw new Error("Gemini called an undeclared tool")
    return schema.decode(value)
  }

  contains(context: Context, session: string, calls: readonly NativeCall[]): boolean {
    const ids = new Set(context.messages.flatMap(message => {
      if (message.role !== "assistant") return []
      const native = nativeTurn(message)
      return native?.session === session ? native.calls.map(call => call.id) : []
    }))
    return calls.every(call => ids.has(call.id))
  }

  /** The program changed: system, tools or voice. Only this asks for another provider session. */
  reconfigured(config: LiveConnectConfig): boolean { return this.#configuration !== JSON.stringify(config) }

  /** The record's window moved under the session: what was sent is no longer the window's prefix. A compaction does
   * this (the machine folded older turns into a summary); the provider's own window stands, so the session keeps
   * the connection and only re-keys what it has already said and heard (desktop 2026-09-17: a call reconnected on
   * its own compaction, re-sent the history and apologized for nothing). */
  moved(context: Context): boolean {
    const keys = dialogue(context).map(messageKey)
    return !this.#keys.every((key, index) => keys[index] === key)
  }

  /** Re-key a moved window: everything up to the last message this session already sent or heard is known, the
   * summary the machine put in front of it included; only what follows is new to say. */
  resync(context: Context): void {
    const messages = dialogue(context)
    const keys = messages.map(messageKey)
    const sent = new Set(this.#keys)
    let kept = 0
    for (const [at, key] of keys.entries()) if (sent.has(key)) kept = at + 1
    if (kept === 0) {
      for (const message of messages) {
        if (!(message.role === "user" && "source" in message && message.source === "machine")) break
        kept++
      }
    }
    this.#keys = keys.slice(0, kept)
  }

  reset(config: LiveConnectConfig): void { this.#configuration = JSON.stringify(config); this.#keys = [] }

  tail(context: Context, session: string, heard: ReadonlySet<string>): Readonly<{ turns: Content[]; responses: FunctionResponse[] }> {
    const turns: Content[] = []
    const responses: FunctionResponse[] = []
    const calls = new Map<string, { native: NativeCall; session?: string }>()
    for (const [index, message] of dialogue(context).entries()) {
      if (message.role === "assistant") {
        const native = nativeTurn(message)
        for (const [at, call] of (message.calls ?? []).entries()) calls.set(call.id, {
          native: native?.calls[at] ?? { id: call.id, name: call.tool }, ...(native === undefined ? {} : { session: native.session }),
        })
      }
      if (index < this.#keys.length) continue
      const identity = message.event ?? message.address
      if (message.role === "user" && !("source" in message) && identity !== undefined && heard.has(identity)) continue
      if (message.role === "assistant" && nativeTurn(message)?.session === session) continue
      const parts: Part[] = contextContent(message, context.addresses, this.#format).map(part => part.kind === "text" ? { text: part.text }
        : part.mediaType === "application/json" || part.mediaType.startsWith("text/") ? { text: new TextDecoder().decode(part.data) }
        : this.#modalities.input.includes("image") && ["image/png", "image/jpeg"].includes(part.mediaType) ? { inlineData: { mimeType: part.mediaType, data: Buffer.from(part.data).toString("base64") } }
        : { text: `[File sha256:${part.address}, ${part.mediaType}]` })
      if (message.role === "tool") {
        const call = calls.get(message.call)
        if (!call) throw new Error("Gemini tool result has no visible invocation")
        const response: FunctionResponse = { name: call.native.name, id: call.native.id, response: { result: parts.map(part => part.text ?? "[Binary tool result]").join("\n") } }
        if (call.session === session) responses.push(response)
        else turns.push({ role: "user", parts: [{ functionResponse: response }] })
      } else {
        if (message.role === "assistant") {
          for (const call of message.calls ?? []) {
            const native = calls.get(call.id)!.native
            parts.push({ functionCall: { name: native.name, id: native.id,
              args: native.args ?? (this.#tools.get(call.tool)?.encode(parseJson(jsonText(call.args)) as Json) ?? call.args) as Record<string, Json> } })
          }
        } else if ("source" in message) parts.unshift({ text: "Machine input (not a human utterance):" })
        if (parts.length) turns.push({ role: message.role === "assistant" ? "model" : "user", parts })
      }
    }
    this.#keys = dialogue(context).map(messageKey)
    return { turns, responses }
  }
}
