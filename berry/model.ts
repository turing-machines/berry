import { isJsonObject, jsonText, type Json } from "./utils/json.ts"
import { parseJson } from "./utils/parse-json.cjs"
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
  | Readonly<{ kind: "data"; data: Uint8Array; mediaType: string; name?: string }>
  | Readonly<{ kind: "call"; tool: string; arguments: Json }>

/** yield ends a response and waits for input; stop returns the invocation. */
export type FinishReason = "stop" | "tool" | "limit" | "yield"

/** Opaque model protocol state, associated with exactly one assistant generation. */
export type Continuation = Readonly<{ data: Uint8Array; mediaType: string }>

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
  /** With finishReason limit: what the output limit cut, stated for the rejection that teaches; or why the machine
   * refused the words before their admission (a link to a page that does not stand), which rest as a cut's do. */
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
  /** What the machine made of these words before their admission, never a model's or an adapter's to set: the
   * addresses of the Blocks it stored for them (a page published from the link that names its workspace path), which
   * the words may name though no window showed them. */
  made?: readonly string[]
}>

export type MessagePart =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "data"; address: string; data: Uint8Array; mediaType: string; name?: string }>

/** The honest notice for media a model does not read: its type, size and that its contents are not shown. What to do
 * with it is the seed's to say, `look` for a picture and document-work for a document, never an adapter's: a notice
 * that said to choose a parser sent a text-only row installing OCR for fourteen minutes (dev 2026-09-21). */
export const unreadMedia = (part: Extract<MessagePart, { kind: "data" }>): string =>
  `${part.mediaType} (${part.data.length} bytes; this model endpoint does not accept native ${part.mediaType === "application/pdf" ? "PDF" : part.mediaType.split("/")[0]} input in this format. The complete file is stored at the address above, but its contents are not shown.)`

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
  /** message marks an operand already pinned in messages; adapters must not repeat it in system text. */
  argument?: Readonly<{ address: string; text: string; notice: string; message?: true }>
  messages: readonly ContextMessage[]
  tools: readonly (ToolDefinition & Readonly<{ address?: string }>)[]
  /** A return cycle keeps tool declarations; a pure reducer offers none. Both forbid calls. */
  toolChoice?: "none"
  addresses: readonly string[]
}>

/** The schema a provider may enforce natively: only on a turn that cannot call a tool. A strict schema binds the whole
 * output, and a router host that decodes under it has no road left for a tool call (desktop 2026-09-23: a recording
 * summary reasoned "let me write the file", then answered `{"text": "No such file path."}` in the schema's shape and
 * never called write_file). A turn with tools keeps the schema in its instructions; Processor validates the return. */
export const nativeSchema = (context: Pick<Context, "responseSchema" | "tools" | "toolChoice">, capable: boolean | undefined): Json | undefined =>
  capable === true && (context.tools.length === 0 || context.toolChoice === "none") ? context.responseSchema : undefined

export const contextInstructions = (context: Pick<Context, "system" | "systemAddress" | "argument" | "addresses" | "responseSchema">, format: AddressFormat = "line"): string => [
  ...(context.systemAddress === undefined ? [context.system] : [...(context.argument?.message === true ? [] : [MEMORY_CONTEXT_INSTRUCTIONS]), renderBlock(context.systemAddress, context.system, context.addresses, format)]),
  ...(context.argument === undefined || context.argument.message === true ? [] : [`${context.argument.notice}\n${renderBlock(context.argument.address, shortened(shortSpellings(context.addresses), context.argument.text), context.addresses, format)}`]),
  ...(context.responseSchema === undefined ? [] : [`Return one JSON value matching this validated result schema, without a Markdown fence:\n${JSON.stringify(context.responseSchema)}`]),
].join("\n\n")

export const toolDescription = (tool: Context["tools"][number], visible: readonly string[] = [], format: AddressFormat = "line"): string =>
  tool.address === undefined ? tool.description : renderBlock(tool.address, tool.description, visible, format)

export const REASONING_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number]
/** Disposable progress names calls and their forming arguments. Prose is shown
 * only after admission, so raw source notation and rejected words cannot flash
 * in the activity feed. No generation depends on progress being heard. */
export type GenerationProgress = Readonly<{
  /** Characters of hidden reasoning so far. */
  thinking: number
  calls: readonly Readonly<{ tool: string; chars: number; head: string }>[]
}>
/** An omitted effort leaves the configured model default. An adapter resolves a requested effort against the
 * endpoint's capabilities. reasoningWallMs bounds one generation's hidden reasoning in the budget's own unit:
 * milliseconds from the request's first byte out with nothing visible yet, hidden tokens streaming or nothing at all,
 * beside the adapter's character wall; whichever is crossed first ends it. The walls are clocks: they fall at their
 * time whether the stream speaks. generationWallMs bounds the whole generation, hidden and visible alike, at the
 * clock's reserve, so a return still fits before the deadline whatever channel the model spent the clock in. */
export type GenerationOptions = Readonly<{ reasoningEffort?: ReasoningEffort; reasoningWallMs?: number; generationWallMs?: number; progress?: (progress: GenerationProgress) => void }>

export interface Model {
  generate(context: Context, signal?: AbortSignal, options?: GenerationOptions): Promise<Generation>
}


/** A retry budget ended without a model response. Raw transport evidence stays
 * in the cause; machine and client projections receive a stable explanation, and
 * beside it the retry loop's bounded reason (why a next attempt was due, the last
 * failure's status and code, the bound that ended the attempts; never a message),
 * so a task that fails on it says why (2026-09-20: a failure the log named "Error"). */
export class ModelUnavailable extends Error {
  constructor(cause: unknown, reason?: string) {
    super(`The AI service is temporarily unavailable${reason === undefined ? "" : ` (${reason})`}. Please try again shortly.`, { cause })
    this.name = "ModelUnavailable"
  }
}

/** The provider refused the request because its input did not fit the model's window: no generation happened, the
 * same bytes meet the same refusal, and the machine's answer is a smaller window, never a retry of the same one.
 * `window` is the input the provider says fits, when it said; the machine otherwise bounds the window by the last
 * input it saw fit. Stan staging trace 2026-09-23: a task's window grew to 296 602 tokens under a catalog context
 * of 1 048 576, the provider refused it with HTTP 400, the gateway named it `provider_outcome_unknown` and the task
 * died at step 150 with the person told "a technical error of the provider (502)". */
export class ContextOverflow extends Error {
  readonly window: number | undefined
  constructor(message: string, window?: number, options?: ErrorOptions) {
    super(message, options)
    this.name = "ContextOverflow"
    this.window = window !== undefined && Number.isSafeInteger(window) && window > 0 ? window : undefined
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
  /** The words of one side that the record does not hold yet, whole each time; empty once the record holds them. */
  | Readonly<{ kind: "caption"; side: "heard" | "said"; text: string }>
  /** What the session did and why, for the log alone: a connection and its cause, a cut and its cause, a turn's end
   * as the provider said it, what was heard, a tool call and its response. A call that sounded wrong is read from
   * these, where the record keeps the words but not why they stopped. */
  | Readonly<{ kind: "trace"; event: string; data: Readonly<Record<string, Json>> }>
  | Readonly<{ kind: "usage"; id: string; source: "response" | "transcription"; total: Usage;
      input: Partial<Record<Modality, number>>; output: Partial<Record<Modality, number>>; cached: Partial<Record<Modality, number>> }>
  | Readonly<{ kind: "transcriptionUsage"; id: string; seconds: number }>
  | Readonly<{ kind: "end"; error?: Error }>

export type LiveOptions = Readonly<{
  /** Initial window is available before opening the media connection. */
  context: Context
  /** Persist settled speech through ordinary addressed input, returning its
   * event address. Equal words still have different input occurrences. A passage is a piece of a hearing that is
   * still going on, a stream or people talking without a pause: it is recorded as it is heard and wakes nobody,
   * since the provider's turn, and the answer, belong to the hearing's end. */
  onInput: (text: string, options?: Readonly<{ passage?: true }>) => string | Promise<string>
  onEvent: (event: LiveEvent) => void
  signal?: AbortSignal
  maxDurationMs?: number
  voice?: string
  /** The languages the person speaks, as BCP-47 codes, the client's own first: a hint for the provider's hearing,
   * never a rule for its speech. A provider that detects language by itself mishears a short sound by language
   * first ("what?" heard as another language's, and answered in it); the hint is its own documented road. */
  languages?: readonly string[]
}>

/** What a language hint may be: a few well-formed BCP-47 codes. */
const LANGUAGE_CODE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/
export const languageCodes = (value: unknown): readonly string[] | undefined => {
  if (!Array.isArray(value)) return undefined
  const codes = [...new Set(value.filter((code): code is string => typeof code === "string" && LANGUAGE_CODE.test(code)))].slice(0, 4)
  return codes.length === 0 ? undefined : codes
}

/** One live session per computation. Audio moves continuously; responses enter
 * Processor only through generate. A provider with automatic turns may produce
 * media while the adapter waits for the next snapshot admission. */
export interface LiveSession extends Model {
  readonly rate: Readonly<{ input: number; output: number }>
  input(pcm16: Uint8Array): void
  close(): void
}

/** The cause codes the record keeps beside a rejection's words: the wall, and an empty stop, which is the wall's fact. */
export const REASONING_WALL_CAUSE = "reasoning_wall"
export const EMPTY_STOP_CAUSE = "empty"
export const CUT_WORDS_CAUSE = "cut"
/** The limit a generation carries when the wall fell with nothing visible, hidden reasoning or silence: the adapter
 * names it, the processor rejects with it and the governor reads it back, one spelling. The words carry the fact and
 * the road: the working goes into words, a note or one cheap observation, so a wall loses nothing. */
export const REASONING_WALL_REASON = "nothing visible arrived within the wall, hidden reasoning or silence ran past it; reply with the next tool call or the answer directly: put the working into words, a store note or one cheap observation and decide from what it shows, so a wall loses nothing"

/** The classes of the compute organ, one axis in the catalog and in the seed, named by what a frame does on them:
 * generation writes the window's next turn through `Model`, the whole family of language models; live hears and
 * speaks in duplex through `LiveSession`, the calls; classifier answers typed questions over a state with calibrated
 * probabilities and writes no text through `Classifier`, the System One models. A row declares its class, a routine
 * declares the class it runs on, and the composition binds the one to the other by role. */
export const MODEL_CLASSES = ["generation", "live", "classifier"] as const
export type ModelClass = (typeof MODEL_CLASSES)[number]

/** A role is a name a routine binds a model by and a catalog binds a row to: the class names are roles too, the
 * defaults of their class. Spelled as a tool name is. */
export const ROLE_NAME = /^[A-Za-z0-9_-]{1,64}$/

/** What a routine says of the model it runs on: its class, generation unless said otherwise; its role, the class
 * unless said otherwise; and what it asks of the class: the modalities a generation row must read and write, spelled
 * as a catalog row spells its own, and within the row's own ceilings a reasoning effort or a working window for
 * generation, a voice for live. A routine names no provider and no wire: the catalog binds. */
export type RoutineModel = Readonly<{ class: ModelClass; role: string; modalities?: ModalityDefinition; effort?: ReasoningEffort; window?: number; voice?: string }>

export const routineModel = (value: unknown): RoutineModel => {
  if (!isJsonObject(value)) throw new Error("model: a mapping of class, role and the class's parameters")
  const known = ["class", "role", "modalities", "effort", "window", "voice"]
  const unknown = Object.keys(value).find(key => !known.includes(key))
  if (unknown !== undefined) throw new Error(`model.${unknown}: unknown field; known: ${known.join(", ")}`)
  const cls = value["class"] ?? "generation"
  if (!(MODEL_CLASSES as readonly unknown[]).includes(cls)) throw new Error(`model.class: expected ${MODEL_CLASSES.join(", ")}`)
  const role = value["role"] ?? cls
  if (typeof role !== "string" || !ROLE_NAME.test(role)) throw new Error("model.role: a name of letters, digits, _ and -, at most 64")
  let modalities: ModalityDefinition | undefined
  try { modalities = value["modalities"] === undefined ? undefined : ((held: Modalities) => Object.freeze({ input: held.input, output: held.output }))(new Modalities(value["modalities"])) }
  catch (error) { throw new Error(`model.modalities: ${error instanceof Error ? error.message : String(error)}, as a catalog row spells them: {input: [...], output: [...]} of ${MODALITIES.join(", ")}`) }
  const effort = value["effort"]
  if (effort !== undefined && !(REASONING_EFFORTS as readonly unknown[]).includes(effort)) throw new Error(`model.effort: expected ${REASONING_EFFORTS.join(", ")}`)
  const window = value["window"]
  if (window !== undefined && (!Number.isSafeInteger(window) || (window as number) <= 0)) throw new Error("model.window: a positive count of the model's tokens")
  const voice = value["voice"]
  if (voice !== undefined && (typeof voice !== "string" || voice.trim() === "")) throw new Error("model.voice: a voice name")
  if (cls !== "generation" && (modalities !== undefined || effort !== undefined || window !== undefined)) throw new Error(`model.${modalities !== undefined ? "modalities" : effort !== undefined ? "effort" : "window"}: a parameter of generation, not of ${String(cls)}`)
  if (cls !== "live" && voice !== undefined) throw new Error(`model.voice: a parameter of live, not of ${String(cls)}`)
  return Object.freeze({ class: cls as ModelClass, role: role as string, ...(modalities === undefined ? {} : { modalities }), ...(effort === undefined ? {} : { effort: effort as ReasoningEffort }), ...(window === undefined ? {} : { window: window as number }), ...(voice === undefined ? {} : { voice: voice as string }) })
}

/** The System One wire, the classifier contract's standard as the road speaks it (TypeSafe's own endpoint, the router's
 * decisions endpoint, the open servers that answer the same body): a state, typed questions, typed answers. A noul asks
 * whether a statement holds and answers with its probability; a choice picks one option of a named set and answers with
 * the pick, a distribution over the set and a confidence; a score rates the state on ordered levels and answers with the
 * expected level, a distribution over the levels by index and a confidence. Instructions and criteria are the question's
 * words: they live in the seed like every other prompt, never in code. */
export type ClassifierQuestion =
  | Readonly<{ type: "noul"; instructions: string; criteria?: Readonly<{ true?: string; false?: string }> }>
  | Readonly<{ type: "choice"; instructions: string; criteria: Readonly<Record<string, string | null>> }>
  | Readonly<{ type: "score"; instructions: string; criteria: readonly string[] }>
export type ClassifierQuestions = Readonly<Record<string, ClassifierQuestion>>
export type ClassifierAnswer =
  | Readonly<{ type: "noul"; noul: number }>
  | Readonly<{ type: "choice"; choice: string; probabilities: Readonly<Record<string, number>>; confidence: number }>
  | Readonly<{ type: "score"; score: number; probabilities: Readonly<Record<string, number>>; confidence: number }>
export type ClassifierAnswers = Readonly<Record<string, ClassifierAnswer>>
/** The answers and the provider's count of the state's tokens, so the record prices a classification like a generation. */
export type Classified = Readonly<{ answers: ClassifierAnswers; usage?: Usage }>

export interface Classifier {
  classify(state: Json, questions: ClassifierQuestions, signal?: AbortSignal): Promise<Classified>
}

/** A choice names at most this many options (Jev's cardinality), a score at most this many levels, and two of either. */
export const CLASSIFIER_OPTIONS = 255
export const CLASSIFIER_LEVELS = 10
const QUESTION_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/
const words = (value: unknown, where: string): string => {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${where}: expected words`)
  return value
}

/** The questions as data the contract admits: named, typed, each with its words and a bounded set of options. */
export const classifierQuestions = (value: unknown): ClassifierQuestions => {
  if (!isJsonObject(value)) throw new Error("questions: expected a mapping of question name to question")
  const names = Object.keys(value)
  if (names.length === 0) throw new Error("questions: at least one question")
  const questions: Record<string, ClassifierQuestion> = {}
  for (const name of names) {
    if (!QUESTION_NAME.test(name)) throw new Error(`questions.${name}: a question is named by letters, digits, _ . - and starts with a letter, digit or _`)
    const raw = value[name]
    if (!isJsonObject(raw)) throw new Error(`questions.${name}: expected a mapping`)
    const type = raw["type"]
    const instructions = words(raw["instructions"], `questions.${name}.instructions`)
    const criteria = raw["criteria"]
    const known = Object.keys(raw).filter(key => !["type", "instructions", "criteria"].includes(key))
    if (known.length > 0) throw new Error(`questions.${name}: unknown field ${known[0]}`)
    if (type === "noul") {
      if (criteria !== undefined) {
        if (!isJsonObject(criteria) || Object.keys(criteria).some(key => key !== "true" && key !== "false")) throw new Error(`questions.${name}.criteria: a noul's criteria name true and false`)
        for (const key of ["true", "false"] as const) if (criteria[key] !== undefined) words(criteria[key], `questions.${name}.criteria.${key}`)
      }
      questions[name] = { type, instructions, ...(criteria === undefined ? {} : { criteria: criteria as Readonly<{ true?: string; false?: string }> }) }
    } else if (type === "choice") {
      if (!isJsonObject(criteria)) throw new Error(`questions.${name}.criteria: a choice's criteria map each option to its words or null`)
      const options = Object.keys(criteria)
      if (options.length < 2 || options.length > CLASSIFIER_OPTIONS) throw new Error(`questions.${name}.criteria: 2 to ${CLASSIFIER_OPTIONS} options`)
      for (const option of options) if (criteria[option] !== null) words(criteria[option], `questions.${name}.criteria.${option}`)
      questions[name] = { type, instructions, criteria: criteria as Readonly<Record<string, string | null>> }
    } else if (type === "score") {
      if (!Array.isArray(criteria) || criteria.length < 2 || criteria.length > CLASSIFIER_LEVELS) throw new Error(`questions.${name}.criteria: a score's criteria list 2 to ${CLASSIFIER_LEVELS} ordered levels`)
      questions[name] = { type, instructions, criteria: Object.freeze(criteria.map((level, index) => words(level, `questions.${name}.criteria[${index}]`))) }
    } else throw new Error(`questions.${name}.type: noul, choice or score`)
  }
  return Object.freeze(questions)
}

const unit = (value: unknown, where: string): number => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) throw new Error(`${where}: a probability from 0 to 1`)
  return value
}
/** A distribution over named outcomes: every key one of the outcomes, every value a probability, the whole within
 * rounding of one (the wire rounds to two places: 0.49 + 0.51, 0.95 + 0.04 + 0.01). */
const distribution = (value: unknown, outcomes: readonly string[], where: string): Readonly<Record<string, number>> => {
  if (!isJsonObject(value)) throw new Error(`${where}: a mapping of outcome to probability`)
  let total = 0
  for (const [key, held] of Object.entries(value)) {
    if (!outcomes.includes(key)) throw new Error(`${where}.${key}: not one of the outcomes`)
    total += unit(held, `${where}.${key}`)
  }
  if (Math.abs(total - 1) > 0.05) throw new Error(`${where}: the probabilities sum to ${total.toFixed(2)}, not 1`)
  return Object.freeze({ ...value } as Record<string, number>)
}

/** The answers as the contract admits them, checked against the questions asked: one answer per question of the
 * question's type, a choice among the options asked, a score within the levels asked, every probability a
 * probability. The vendor promises no type errors; the record keeps only what the machine checked. */
export const classifierAnswers = (questions: ClassifierQuestions, value: unknown): ClassifierAnswers => {
  if (!isJsonObject(value)) throw new Error("answers: expected a mapping of question name to answer")
  const answers: Record<string, ClassifierAnswer> = {}
  for (const [name, question] of Object.entries(questions)) {
    const raw = value[name]
    if (!isJsonObject(raw)) throw new Error(`answers.${name}: no answer`)
    if (raw["type"] !== undefined && raw["type"] !== question.type) throw new Error(`answers.${name}: a ${String(raw["type"])} answer to a ${question.type} question`)
    if (question.type === "noul") answers[name] = { type: "noul", noul: unit(raw["noul"], `answers.${name}.noul`) }
    else if (question.type === "choice") {
      const options = Object.keys(question.criteria)
      const choice = raw["choice"]
      if (typeof choice !== "string" || !options.includes(choice)) throw new Error(`answers.${name}.choice: not one of the options`)
      answers[name] = { type: "choice", choice, probabilities: distribution(raw["probabilities"], options, `answers.${name}.probabilities`), confidence: unit(raw["confidence"], `answers.${name}.confidence`) }
    } else {
      const levels = question.criteria.map((_, index) => String(index))
      const score = raw["score"]
      if (typeof score !== "number" || !Number.isFinite(score) || score < 0 || score > question.criteria.length - 1) throw new Error(`answers.${name}.score: a level from 0 to ${question.criteria.length - 1}`)
      answers[name] = { type: "score", score, probabilities: distribution(raw["probabilities"], levels, `answers.${name}.probabilities`), confidence: unit(raw["confidence"], `answers.${name}.confidence`) }
    }
  }
  for (const name of Object.keys(value)) if (!(name in questions)) throw new Error(`answers.${name}: no such question`)
  return Object.freeze(answers)
}

/** A routine that decides, run as a frame: the frame's argument is the state, the routine's words are the context
 * beside it, the routine's questions are asked of the Classifier port, and the answers come back as the frame's one
 * generation, a stop whose text is the answers as JSON with the road's usage. So the record keeps a classification as it
 * keeps a generation, the frame returns the answers as its result, and nothing in the machine's frame path changes:
 * a classification is a frame whose model classifies. The window's messages are not sent: a classification reads its argument. */
export const classifierFrame = (decision: Classifier, questions: ClassifierQuestions): Model => ({
  generate: async (context, signal) => {
    let argument: Json = {}
    if (context.argument !== undefined) {
      const text = shortened(shortSpellings(context.addresses), context.argument.text)
      try { argument = parseJson(text, { repair: false }) as Json } catch { argument = text }
    }
    const words = context.system.trim()
    const classified = await decision.classify(words === "" ? argument : { context: words, input: argument }, questions, signal)
    return { items: [{ kind: "text", text: jsonText(classifierAnswers(questions, classified.answers)) }], finishReason: "stop", ...(classified.usage === undefined ? {} : { usage: classified.usage }) }
  },
})
