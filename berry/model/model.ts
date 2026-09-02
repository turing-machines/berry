import type { Address } from "../memory/address.ts"
import type { Json } from "../memory/codec.ts"

export type ModelContent =
  | Readonly<{ type: "text"; text: string }>
  | Readonly<{ type: "tool_call"; callId: string; name: string; args: Json }>
  | Readonly<{ type: "tool_result"; callId: string; content: string; error?: boolean }>
  | Readonly<{ type: "payload"; descriptor: Address; mediaType: string; size: number; bytes: Uint8Array }>

export type ModelMessage = Readonly<{
  address: Address
  role: "user" | "assistant" | "tool"
  content: readonly ModelContent[]
  /** Opaque continuation from an earlier response. */
  continuation?: Json
}>

export type ModelTool = Readonly<{
  name: string
  description: string
  parameters: Json
}>

export type ModelRequest = Readonly<{
  system: Readonly<{ address: Address; text: string }>
  argument?: Readonly<{ address: Address; text: string }>
  messages: readonly ModelMessage[]
  tools: readonly ModelTool[]
  /** Berry's visible names are request-local correlation data. An adapter
   * may render them but cannot resolve or mint durable identity. */
  addresses: ReadonlyMap<string, Address>
}>

/** Provider-neutral matter returned by one finite model pass. Wire event
 * names, finish reasons, token field names, and stringified arguments die in
 * the provider adapter. Output order and usage survive. */
export type ModelOutput =
  | Readonly<{ type: "text"; text: string }>
  | Readonly<{ type: "tool_call"; name: string; args: Json }>

export type ModelUsage = Readonly<{
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cachedInputTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
  /** the tier the pass ran under, as the provider names it (default, flex, priority, batch) */
  serviceTier?: string
}>

type ModelResponseBase = Readonly<{
  output: readonly ModelOutput[]
  usage?: ModelUsage
  /** Opaque provider state that is required to continue the same reasoning
   * protocol. Processor records it but never interprets or renders it. */
  continuation?: Json
}>

export type ModelResponse = ModelResponseBase & (
  | Readonly<{ status: "completed" }>
  | Readonly<{ status: "incomplete"; reason: "max_output" | "other" }>
  | Readonly<{ status: "refused" }>
)

/** The only active port of Processor: one context becomes one neutral model response. */

export interface Model {
  /** The optional signal is the console interrupt's hand: an aborted
   * request throws, and the loop discards the turn — the model honors
   * it or ignores it; the arbiter race stays the correctness fence. Forked
   * branches pass observe=false because the one transient stream has no
   * branch register; their committed Blocks remain the observable truth. */
  respond(request: ModelRequest, signal?: AbortSignal, observe?: boolean): Promise<ModelResponse>
}

/**
 * THE TRANSIENT — the cycle in flight, watched (research/streaming.md):
 * the organ speaks its pass as it forms, and a configured watch hears it.
 * Never a commit path: the record is what the model's fold assembled and
 * the step appended; what the watch heard is withdrawable — a reader
 * draws it provisionally and replaces it with the record (memory is
 * the one truth). What memory DOES see — a queued input, a trap standing
 * under its running handlers, the halt — is read from memory, never
 * repeated here. The events carry no turn: the endpoint that forwards them
 * tags the tip the cycle stands on.
 */
export type StreamEvent =
  /** The pass began: the request is on the wire and no token has come —
   * the pre-flow window (time to first token), the one stretch memory
   * cannot tell from idle. */
  | Readonly<{ kind: "start" }>
  | Readonly<{ kind: "delta"; text: string }>
  /** The model reasons before speaking: the volume is the one sign of
   * life while no words come — never a record, never page text. */
  | Readonly<{ kind: "reasoning"; chars: number }>
  /** The model writes a call: the tool's name and the running size of its
   * arguments — the sign of life after the words and before the record (a
   * long `store`, a child's `system`); the call itself is the record's. */
  | Readonly<{ kind: "call"; name: string; chars: number }>
  /** The model's stream closed whole; the record follows in memory. */
  | Readonly<{ kind: "done" }>
  /** The stream tore or was cut: nothing commits — the transient is withdrawn. */
  | Readonly<{ kind: "abort" }>

export type Listener = (event: StreamEvent) => void

/** The one fan-out from every model's transient to whoever watches — the
 * composition configures `watch` into the models and hands `subscribe` to the
 * endpoint; a listener that throws never breaks a pass. */
export class ModelEvents {
  readonly #listeners = new Set<Listener>()

  emit(event: StreamEvent): void {
    for (const listener of this.#listeners) {
      try {
        listener(event)
      } catch {
        /* a watcher's fault is the watcher's */
      }
    }
  }

  subscribe(listener: Listener): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }
}
