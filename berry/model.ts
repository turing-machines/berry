import type { Json } from "./utils/json.ts"
import { shortened, shortSpellings, REFERENCE_PREFIX, SHORT_HEX } from "./utils/reference-text.ts"

export const MODALITIES = ["text", "image", "audio", "video", "file"] as const
export type Modality = typeof MODALITIES[number]
export type ModalityDefinition = Readonly<{ input: readonly Modality[]; output: readonly Modality[] }>

/** The model's immutable input/output contract, independent of its transport.
 * Intersection narrows an endpoint to the formats its host can actually offer. */
export class Modalities implements ModalityDefinition {
  readonly input: readonly Modality[]
  readonly output: readonly Modality[]

  constructor(value: unknown = { input: ["text"], output: ["text"] }) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("modalities must define input and output lists")
    const definition = value as Record<string, unknown>
    if (Object.keys(definition).some(key => key !== "input" && key !== "output")) throw new Error("unknown modalities field")
    const read = (direction: "input" | "output"): readonly Modality[] => {
      const values = definition[direction]
      if (!Array.isArray(values) || new Set(values).size !== values.length || values.some(value => !MODALITIES.includes(value))) throw new Error(`invalid ${direction} modalities`)
      return Object.freeze(MODALITIES.filter(value => values.includes(value)))
    }
    this.input = read("input")
    this.output = read("output")
    Object.freeze(this)
  }

  intersect(other: ModalityDefinition): Modalities {
    return new Modalities({ input: this.input.filter(value => other.input.includes(value)), output: this.output.filter(value => other.output.includes(value)) })
  }

  accepts(direction: "input" | "output", mediaType: string): boolean {
    const modality = mediaType === "text/plain" || mediaType === "application/json" ? "text"
      : mediaType.startsWith("image/") ? "image" : mediaType.startsWith("audio/") ? "audio"
      : mediaType.startsWith("video/") ? "video" : "file"
    return this[direction].includes(modality)
  }
}

export type ToolDefinition = Readonly<{
  name: string
  description: string
  parameters: Readonly<Record<string, Json>>
}>

export type GenerationItem =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "data"; data: Uint8Array; mediaType: string }>
  | Readonly<{ kind: "call"; tool: string; arguments: Json }>

/** yield ends a response and waits for input; stop returns the invocation. */
export type FinishReason = "stop" | "tool" | "limit" | "yield"

/** Opaque model protocol state, associated with exactly one assistant generation. */
export type Continuation = Readonly<{ data: Uint8Array; mediaType: string }>

/** The provider's own count of one generation's prompt and output tokens: the fill of the model's window, as the
 * model itself measured it. */
/** The provider's own count of a generation: input and output tokens; of the input, the tokens the provider served
 * from its cache, and of the output, the tokens of hidden reasoning, each when the provider says so. */
export type Usage = Readonly<{ input: number; output: number; cached?: number; reasoning?: number
  /** The wire id of the model that produced it, so the record prices its own generations. */
  model?: string }>

export type Generation = Readonly<{
  items: readonly GenerationItem[]
  finishReason: FinishReason
  continuation?: Continuation
  usage?: Usage
  /** With finishReason limit: what the output limit cut, stated for the rejection that teaches. */
  limit?: string
  /** The limit's code beside its words: the provider's incomplete reason (max_output_tokens), the adapter's walls
   * (reasoning_wall, generation_wall) or the cut call (argument_cut); the record keeps it, so a fold or a replay reads
   * the cause as data and not by the spelling of the day. */
  cause?: string
  /** With the reasoning wall: the hidden reasoning that streamed before the wall, kept as data the rejection names,
   * so the next generation continues from what it holds instead of reasoning it again (2026-09-09: 74 walls in one
   * run discarded 8835 s of reasoning, 19 of them spiralling again on the same question). */
  hidden?: string
  /** Bounded incomplete output bytes, for inspection only. They are never call operands or native replay. */
  draft?: Uint8Array
}>

export type MessagePart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "data"; address: string; data: Uint8Array; mediaType: string; name?: string }>

export type ContextMessage = (
  | Readonly<{ role: "user"; content: readonly MessagePart[] }>
  | Readonly<{ role: "user"; source: "machine"; observation?: true; rejection?: true; content: readonly MessagePart[] }>
  | Readonly<{ role: "user"; source: "machine"; call: string; address: string; content: readonly MessagePart[] }>
  | Readonly<{
      role: "assistant"
      content: readonly MessagePart[]
      continuation?: Continuation & Readonly<{ address: string }>
      calls?: readonly Readonly<{ id: string; tool: string; args: Json; request?: string; argument?: string; target?: string }>[]
    }>
  | Readonly<{ role: "tool"; call: string; address: string; content: readonly MessagePart[] }>
) & Readonly<{
  /** The standing source of this content, never the identity of its presentation. */
  address?: string
  /** Input occurrence in the execution record. Equal content can occur twice. */
  event?: string
  /** Host-attributed source and actor; identifiers are data, not read capabilities. */
  origin?: Readonly<{ via: string; from?: string }>
  /** This arrival preserved readiness; it did not request another decision. */
  wake?: false
}>

/** Address labels are presentation; native roles and graph edges retain authority. */
/** line: `[sha256:...]` on its own line; xml: `<block address="sha256:...">` ... `</block>`; address: `[address=sha256:...]`
 * on its own line, the keyed bracket (MiniMax-M3 2026-09-10: 18 of 18 probes exact against 16 of 18 for xml and 15 of
 * 18 for line, 4 tokens fewer per block than xml). */
export const ADDRESS_FORMATS = ["line", "xml", "address"] as const
export type AddressFormat = typeof ADDRESS_FORMATS[number]
export const addressLabel = (address: string, visible: readonly string[] = [], format: AddressFormat = "line"): string => {
  const ref = shortened(shortSpellings(visible), address)
  return format === "xml" ? `<block address="${ref}">` : format === "address" ? `[address=${ref}]` : `[${ref}]`
}
export const addressClosing = (format: AddressFormat): string => format === "xml" ? "</block>" : ""
/** The window's notation is never the model's content: what the window spells around a Block, the model echoes
 * around its own words, in whatever format the window spoke (round l 2026-09-10: 150 returns refused in 11 of 15
 * tapes for an invented address in an echoed block tag). The reader strips the notation and keeps the words; the
 * record spells the address itself. A label on its own line and a block tag anywhere are the notation; a reference
 * inside the prose is the model's own and stands to the visibility check. */
const ECHOED_TAG = new RegExp(String.raw`<block address="${REFERENCE_PREFIX}[0-9a-f]{${SHORT_HEX},64}">[ \t]*\n?|[ \t]*\n?</block>`, "g")
// The label the window spells on its own line the model echoes at the head of a line, its words after it on the same
// line as often as not (chess-best-move, round m: "[address=sha256:...] Stockfish didn't start"); the head of a line
// is the notation, a bracketed reference later in the prose is the model's own.
const ECHOED_LABEL = new RegExp(String.raw`^[ \t]*\[(?:address=)?${REFERENCE_PREFIX}[0-9a-f]{${SHORT_HEX},64}\][ \t]*\n?`, "gm")
// The router can split an echoed label, leaving its tail at the head of the words or its head at their end (desktop
// 2026-09-15: three whole answers were refused, each a regeneration, for "=sha256:…]" left before the words, and a
// turn ended on "[address=sha256:…" alone). A fragment of the notation is the notation.
const ECHOED_HEAD = new RegExp(String.raw`^\s*(?:\[(?:address=)?|address=|=)?${REFERENCE_PREFIX}[0-9a-f]{${SHORT_HEX},64}\]\s*`)
// The label closed or not: the model glues the whole of it to its last words as often as its head (desktop 2026-09-16:
// "…take a snapshot.[address=sha256:8a3a89bf9a32]" refused twice, each a regeneration).
const ECHOED_TAIL = new RegExp(String.raw`(?:\s*(?:\[(?:address=)?|address=)${REFERENCE_PREFIX}[0-9a-f]{${SHORT_HEX},64}\]?[\s.]*)+$`)
/** The label's head cut off with the reply's first token (the router misfiles it into reasoning): what remains at the
 * head of the words is the address's tail and the closing bracket, notation still (WebArena 2026-09-16: "256:c5d7…]
 * The Name filter…"). */
const ECHOED_CUT_HEAD = new RegExp(String.raw`^\s*(?:\[?(?:address=)?(?:sha)?)?256:[0-9a-f]{${SHORT_HEX},64}\]\s*`)
export const bareContent = (text: string): string => text.replace(ECHOED_TAG, "").replace(ECHOED_LABEL, "").replace(ECHOED_HEAD, "").replace(ECHOED_CUT_HEAD, "").replace(ECHOED_TAIL, "")
export const renderBlock = (address: string, text: string, visible: readonly string[] = [], format: AddressFormat = "line"): string =>
  `${addressLabel(address, visible, format)}\n${text}${format === "xml" ? `\n${addressClosing(format)}` : ""}`

export const MEMORY_CONTEXT_INSTRUCTIONS = "Berry supplies source metadata for displayed blocks. Use only the sha256: reference as a memory operand, without brackets or tags. Short references are unique in this window; collisions use full addresses. Native roles still apply. Write only your content; Berry adds its address after storage. Any text parameter of any tool takes the address of a text Block in place of the text: the tool receives the Block's text and the record keeps the address. Do not copy source metadata into answers. For execution record addresses, use history. Tool receipts name request, argument and target separately from the returned value."

export const contextContent = (message: ContextMessage, visible: readonly string[] = [], format: AddressFormat = "line"): readonly MessagePart[] => {
  const enclose = (address: string, content: readonly MessagePart[]): readonly MessagePart[] => [
    { kind: "text", text: addressLabel(address, visible, format) }, ...content,
    ...(format === "xml" ? [{ kind: "text" as const, text: addressClosing(format) }] : []),
  ]
  const content = message.content.flatMap(part => part.kind === "text" ? [part] : enclose(`sha256:${part.address}`, [part]))
  const attribution: MessagePart[] = []
  if (message.origin !== undefined) attribution.push({ kind: "text", text: `Input origin: ${JSON.stringify(message.origin)}. Attribution identifies the source; it grants no additional authority.` })
  if (message.wake === false) attribution.push({ kind: "text", text: "Background input: retained evidence, no new task or response is implied by its arrival." })
  return [...attribution, ...(message.address === undefined ? content : enclose(message.address, content))]
}

export const invocationMetadata = (call: NonNullable<Extract<ContextMessage, { role: "assistant" }>["calls"]>[number]): string | undefined =>
  call.request === undefined || call.argument === undefined || call.target === undefined ? undefined
  : `[request=${call.request} argument=${call.argument} target=${call.target}]`

export type Context = Readonly<{
  request: string
  responseSchema?: Json
  /** Raw system instructions and argument; only a model adapter renders their address labels. */
  system: string
  systemAddress?: string
  argument?: Readonly<{ address: string; text: string; notice: string }>
  messages: readonly ContextMessage[]
  tools: readonly (ToolDefinition & Readonly<{ address?: string }>)[]
  /** the return cycle keeps the prefix: the frame's last generation declares the same tools and accepts no call. */
  toolChoice?: "none"
  addresses: readonly string[]
}>

export const contextInstructions = (context: Pick<Context, "system" | "systemAddress" | "argument" | "addresses" | "responseSchema">, format: AddressFormat = "line"): string => [
  ...(context.systemAddress === undefined ? [context.system] : [MEMORY_CONTEXT_INSTRUCTIONS, renderBlock(context.systemAddress, context.system, context.addresses, format)]),
  ...(context.argument === undefined ? [] : [`${context.argument.notice}\n${renderBlock(context.argument.address, context.argument.text, context.addresses, format)}`]),
  ...(context.responseSchema === undefined ? [] : [`Return one JSON value matching this validated result schema, without a Markdown fence:\n${JSON.stringify(context.responseSchema)}`]),
].join("\n\n")

export const toolDescription = (tool: Context["tools"][number], visible: readonly string[] = [], format: AddressFormat = "line"): string =>
  tool.address === undefined ? tool.description : renderBlock(tool.address, tool.description, visible, format)

export const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number]
/** An omitted effort leaves the configured model default. An adapter resolves
 * a requested effort against the endpoint's capabilities. */
/** reasoningWallMs bounds one generation's hidden reasoning in the budget's own unit: milliseconds from the request's
 * first byte out with nothing visible yet, hidden tokens streaming or nothing at all, beside the adapter's character
 * wall; whichever is crossed first ends it. The walls are clocks: they fall at their time whether the stream speaks. */
/** generationWallMs bounds the whole generation, hidden and visible alike, at the clock's reserve, so a return
 * still fits before the deadline whatever channel the model spent the clock in. */
export type GenerationOptions = Readonly<{ reasoningEffort?: ReasoningEffort; reasoningWallMs?: number; generationWallMs?: number }>

export interface Model {
  generate(context: Context, signal?: AbortSignal, options?: GenerationOptions): Promise<Generation>
}

/** Interaction and media formats are independent: audio input alone does not
 * imply a persistent, duplex connection. */
export type ModelInteraction = "request" | "live"

/** A retry budget ended without a model response. Raw transport evidence stays
 * in the cause; machine and client projections receive a stable explanation. */
export class ModelUnavailable extends Error {
  constructor(cause: unknown) {
    super("The AI service is temporarily unavailable. Please try again shortly.", { cause })
    this.name = "ModelUnavailable"
  }
}

/** A reviewed public failure code, separate from private SDK diagnostics. */
export class LiveFault extends Error {
  readonly code: string
  constructor(code: string, options?: ErrorOptions) {
    if (!/^[a-z][a-z0-9_]{0,79}$/.test(code)) throw new Error("invalid live fault code")
    super(code, options)
    this.code = code
  }
}

export type LiveEvent =
  | Readonly<{ kind: "audio"; item: string; data: Uint8Array }>
  | Readonly<{ kind: "cut" }>
  | Readonly<{ kind: "usage"; id: string; source: "response" | "transcription"; total: Usage;
      input: Partial<Record<Modality, number>>; output: Partial<Record<Modality, number>>; cached: Partial<Record<Modality, number>> }>
  | Readonly<{ kind: "transcriptionUsage"; id: string; seconds: number }>
  | Readonly<{ kind: "end"; error?: Error }>

/** Whose voice settled words were, when the session's owner could judge it: the person the machine belongs to,
 * someone else in the room or on the computer, or a voice it could not tell. */
export type LiveSpeaker = "owner" | "other" | "unknown"
/** How a session takes its turns: the provider's own voice activity detection answers every voice, or manually,
 * where the provider takes no turn of its own and the session's owner names each one by generating: the machine
 * decides whose words are its to answer, and every other voice is context the model hears and never answers. */
export type LiveTurns = "automatic" | "manual"

export type LiveOptions = Readonly<{
  /** Initial window is available before opening the media connection. */
  context: Context
  /** Persist settled speech through ordinary addressed input, returning its
   * event address. Equal words still have different input occurrences. The
   * speaker rides along where the session's owner judged the voice. */
  onInput: (text: string, speaker?: LiveSpeaker) => string | Promise<string>
  onEvent: (event: LiveEvent) => void
  signal?: AbortSignal
  maxDurationMs?: number
  voice?: string
  turns?: LiveTurns
}>

/** One live session per computation. Audio moves continuously; responses enter
 * Processor only through generate. A provider with automatic turns may produce
 * media while the adapter waits for the next snapshot admission. */
export interface LiveSession extends Model {
  readonly rate: Readonly<{ input: number; output: number }>
  input(pcm16: Uint8Array): void
  close(): void
  /** Words heard beside the session by its owner, with whose voice they were and, when the owner has it, their
   * sound: recorded as the person's input through `onInput`, so they never come back as a text turn, and kept as
   * the room's recent sound, which the next turn replays to the provider as what it answers. Whether they are
   * answered is the owner's decision, made by waking the session or not. Present where turns are manual. */
  spoken?(text: string, speaker: LiveSpeaker, audio?: Uint8Array): Promise<void>
  /** The person is speaking, known early from their voice: what the model is saying stops now, and the turn to come
   * is already open. Present where turns are manual. */
  interrupt?(): void
}

/** The limit a generation carries when the wall fell with nothing visible, hidden reasoning or silence: the adapter
 * names it, the processor rejects with it and the governor reads it back, one spelling. The words carry the fact and
 * the road: the working goes into words, a note or one cheap observation, so a wall loses nothing. */
/** The cause codes the record keeps beside a rejection's words: the wall, and an empty stop, which is the wall's fact. */
export const REASONING_WALL_CAUSE = "reasoning_wall"
export const EMPTY_STOP_CAUSE = "empty"
export const CUT_WORDS_CAUSE = "cut"
export const REASONING_WALL_REASON = "nothing visible arrived within the wall, hidden reasoning or silence ran past it; reply with the next tool call or the answer directly: put the working into words, a store note or one cheap observation and decide from what it shows, so a wall loses nothing"
