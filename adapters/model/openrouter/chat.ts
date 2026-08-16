import OpenAI from "openai"
import { isJsonObject } from "../../../core/json.ts"
import type { JsonValue } from "../../../core/json.ts"
import type { Model, ModelConfig, ModelContext, ModelEvent, ToolDeclaration } from "../../../ports/model.ts"
import type { Log } from "../../../ports/log.ts"
import { SILENT } from "../../../ports/log.ts"
import type { LeadTransform } from "../openai-wire.ts"
import { DeltaFold, runChat } from "../openai-wire.ts"

/**
 * The OpenRouter adapter: the OpenAI chat dialect spoken through
 * openrouter.ai. This module hides everything the model zoo behind one
 * endpoint does to a clean stream — many models, uneven providers —
 * so no absorber ever leaks into the OpenAI adapter. Its quirk set
 * today (§10.17): the content channel's opening drops stray newlines
 * and scrubs one leaked reasoning marker; MiniMax content is classified
 * behind its own buffer. New zoo behavior lands here and only here
 * (§17.1: quirks stop at their adapter).
 */

/** §10.17: the reasoning-marker CLASS, not an enumeration — vendors
 * namespace their think tags (`<think>`, `</think>`, `</mm:think>`,
 * `<thinking>`, …), and a listed pair let the next vendor's residue
 * through as content on a live tape. */
const MARKER = /^<\/?[^<>\s]{0,24}think(?:ing)?>/
const MARKER_BUILDING = /^<[^<>]{0,30}$/

/** The zoo's opening absorber: leading newlines drop, one stray marker
 * scrubs, a possible marker still building holds; anything else opens
 * verbatim. Exactly two transforms — nothing later is ever touched. */
export const openRouterLead: LeadTransform = (lead) => {
  const stripped = lead.replace(/^\n+/, "")
  // An all-newline lead keeps holding: opening the channel on "" would
  // let a marker in the NEXT chunk through verbatim — the live leak.
  if (stripped.length === 0) return undefined
  if (MARKER.test(stripped)) return stripped.replace(MARKER, "").replace(/^\n+/, "")
  if (MARKER_BUILDING.test(stripped)) return undefined
  return stripped
}

/**
 * MiniMax's documented native tool syntax is XML. OpenRouter normally
 * translates it to OpenAI `tool_calls`, but a live M2 pass returned the
 * internal form through `content`, with its transport separator still
 * present. This is an OpenRouter-zoo absorber (§10.17), deliberately
 * gated by model name in `generate`: a clean provider never sees it.
 */
const MINIMAX_SEPARATOR = "]<]minimax[>["
const MINIMAX_REASONING_CLOSE = /<\/(?:[^<>\s]{1,24}:)?think(?:ing)?>/i

type RecoveredCall = Readonly<{ tool: string; input: JsonValue }>

/** Strict, total reading of one complete MiniMax tool-only message.
 * Unknown tools/parameters, duplicate parameters, malformed values or
 * any prose outside the envelope return undefined: questionable text
 * stays text and can never execute by guess. */
export const parseMiniMaxToolText = (
  source: string,
  tools: readonly ToolDeclaration[],
): readonly RecoveredCall[] | undefined => {
  const text = source.split(MINIMAX_SEPARATOR).join("")
  const outer = /^\s*<(?:minimax:)?tool_call>\s*([\s\S]*?)\s*<\/(?:minimax:)?tool_call>\s*$/.exec(text)
  if (outer?.[1] === undefined) return undefined
  const declared = new Map(tools.map((tool) => [tool.name, tool]))
  const calls: RecoveredCall[] = []
  const invoke = /\s*<invoke\s+name=(["'])([a-zA-Z][a-zA-Z0-9_-]*)\1\s*>([\s\S]*?)<\/invoke>/gy
  let cursor = 0
  while (cursor < outer[1].length) {
    invoke.lastIndex = cursor
    const found = invoke.exec(outer[1])
    if (found === null || found.index !== cursor || found[2] === undefined || found[3] === undefined) return undefined
    const declaration = declared.get(found[2])
    if (declaration === undefined || !isJsonObject(declaration.input)) return undefined
    const properties = isJsonObject(declaration.input["properties"]) ? declaration.input["properties"] : {}
    const input = parseMiniMaxParameters(found[3], properties)
    if (input === undefined) return undefined
    calls.push({ tool: found[2], input })
    cursor = invoke.lastIndex
  }
  return calls.length === 0 ? undefined : calls
}

const parseMiniMaxParameters = (
  body: string,
  properties: Readonly<{ [name: string]: JsonValue }>,
): Readonly<{ [name: string]: JsonValue }> | undefined => {
  const input: { [name: string]: JsonValue } = {}
  let rest = body
  while (rest.trim().length > 0) {
    // Official M2.x form: <parameter name="file">…</parameter>.
    const official = /^\s*<parameter\s+name=(["'])([a-zA-Z][a-zA-Z0-9_-]*)\1\s*>([\s\S]*?)<\/parameter>/.exec(rest)
    // Observed OpenRouter leak: <file>…</file>.
    const direct = /^\s*<([a-zA-Z][a-zA-Z0-9_-]*)\s*>([\s\S]*?)<\/\1>/.exec(rest)
    const name = official?.[2] ?? direct?.[1]
    const raw = official?.[3] ?? direct?.[2]
    const whole = official?.[0] ?? direct?.[0]
    if (name === undefined || raw === undefined || whole === undefined || Object.hasOwn(input, name)) return undefined
    const schema = properties[name]
    if (!isJsonObject(schema)) return undefined
    const value = readMiniMaxValue(xmlText(raw), schema)
    if (value === undefined) return undefined
    input[name] = value
    rest = rest.slice(whole.length)
  }
  return input
}

/** Second observed OpenRouter leak: an object-typed parameter arrives
 * as NESTED XML (`<args><element>…</element><ref>e354</ref></args>`)
 * instead of JSON — a live pass refused it, the raw envelope landed in
 * chat and the click died. Same total strictness as the top level: a
 * declared child property reads by its schema; an undeclared child
 * reads as its string ONLY when the schema leaves the object open and
 * the value carries no further markup; anything questionable refuses
 * and the text stays text. The body arrives entity-decoded once by the
 * caller — children never decode again (no double-unescape). */
const parseMiniMaxObjectXml = (
  body: string,
  schema: Readonly<{ [key: string]: JsonValue }>,
): Readonly<{ [name: string]: JsonValue }> | undefined => {
  const properties = isJsonObject(schema["properties"]) ? schema["properties"] : {}
  const open = schema["additionalProperties"] !== false
  const input: { [name: string]: JsonValue } = {}
  let rest = body
  let found = false
  while (rest.trim().length > 0) {
    const official = /^\s*<parameter\s+name=(["'])([a-zA-Z][a-zA-Z0-9_-]*)\1\s*>([\s\S]*?)<\/parameter>/.exec(rest)
    const direct = /^\s*<([a-zA-Z][a-zA-Z0-9_-]*)\s*>([\s\S]*?)<\/\1>/.exec(rest)
    const name = official?.[2] ?? direct?.[1]
    const raw = official?.[3] ?? direct?.[2]
    const whole = official?.[0] ?? direct?.[0]
    if (name === undefined || raw === undefined || whole === undefined || Object.hasOwn(input, name)) return undefined
    const declared = properties[name]
    if (isJsonObject(declared)) {
      const value = readMiniMaxValue(raw, declared)
      if (value === undefined) return undefined
      input[name] = value
    } else {
      if (!open || raw.includes("<")) return undefined
      input[name] = raw
    }
    rest = rest.slice(whole.length)
    found = true
  }
  return found ? input : undefined
}

const xmlText = (value: string): string =>
  value.replace(/&(lt|gt|amp|quot|apos);/g, (_whole, name: string) => {
    const entities: Readonly<{ [name: string]: string }> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" }
    return entities[name] ?? _whole
  })

/** `undefined` is the refusal sentinel; JSON null remains a lawful value.
 * `raw` arrives entity-decoded exactly once. */
const readMiniMaxValue = (raw: string, schema: Readonly<{ [key: string]: JsonValue }>): JsonValue | undefined => {
  const type = schema["type"]
  if (type === "string") return raw
  if (type === "integer") {
    if (!/^-?(?:0|[1-9]\d*)$/.test(raw)) return undefined
    const value = Number(raw)
    return Number.isSafeInteger(value) ? value : undefined
  }
  if (type === "number") {
    const value = Number(raw)
    return raw.trim() !== "" && Number.isFinite(value) ? value : undefined
  }
  if (type === "boolean") return raw === "true" ? true : raw === "false" ? false : undefined
  if (type === "null") return raw === "null" ? null : undefined
  if (type === "object" || type === "array") {
    try {
      const value = JSON.parse(raw) as JsonValue
      if (type === "array") return Array.isArray(value) ? value : undefined
      return isJsonObject(value) ? value : undefined
    } catch {
      return type === "object" ? parseMiniMaxObjectXml(raw, schema) : undefined
    }
  }
  return undefined
}

/** MiniMax has also leaked an unmarked reasoning prefix followed by only
 * its closing `</mm:think>` marker into content. There is no prefix signal
 * that distinguishes those bytes from an ordinary answer, so this model's
 * content stays held until its call/end boundary. `progress` keeps the
 * machine's liveness walls honest without publishing or recording the
 * uncertain bytes. */
export async function* recoverMiniMaxToolText(
  events: AsyncIterable<ModelEvent>,
  tools: readonly ToolDeclaration[],
  recovered?: (count: number) => void,
  refused?: (sample: string) => void,
): AsyncGenerator<ModelEvent> {
  let held = ""
  let structured = false
  for await (const event of events) {
    if (event.kind === "text") {
      held += event.delta
      yield { kind: "progress" }
      continue
    }
    if (event.kind === "call") {
      structured = true
      if (held.length > 0) {
        const text = scrubMiniMaxReasoning(held)
        if (text.length > 0) yield { kind: "text", delta: text }
        held = ""
      }
      yield event
      continue
    }
    if (event.kind === "end" && held.length > 0) {
      const text = scrubMiniMaxReasoning(held)
      const calls = structured ? undefined : parseMiniMaxToolText(text, tools)
      if (calls === undefined) {
        // Forensics: text that WEARS the tool envelope but refused the
        // strict reading is a new leak shape — the silent branch hid
        // one for a whole live trajectory (nested-XML args).
        if (!structured && (text.includes("<tool_call") || text.includes(MINIMAX_SEPARATOR))) refused?.(text.slice(0, 400))
        if (text.length > 0) yield { kind: "text", delta: text }
      } else {
        let chars = 0
        for (let index = 0; index < calls.length; index += 1) {
          const call = calls[index] as RecoveredCall
          const inputDelta = JSON.stringify(call.input)
          chars += inputDelta.length
          yield { kind: "call", index, tool: call.tool, inputDelta, tokens: Math.ceil(chars / 4) }
        }
        recovered?.(calls.length)
      }
      held = ""
    }
    yield event
  }
  // A transport that ends without its terminal event still loses
  // nothing; foldStream normally supplies `end`.
  if (held.length > 0) {
    const text = scrubMiniMaxReasoning(held)
    if (text.length > 0) yield { kind: "text", delta: text }
  }
}

const scrubMiniMaxReasoning = (text: string): string => {
  const close = MINIMAX_REASONING_CLOSE.exec(text)
  return close === null ? text : text.slice(close.index + close[0].length).replace(/^\s+/, "")
}

export type OpenRouterConfig = Readonly<{
  apiKey: string
  /** Transport override; absent, openrouter.ai speaks. */
  baseURL?: string
  /** §18.3: the `model.openrouter` channel; unwired says nothing. */
  log?: Log
}>

/** One catalog row: the model's modalities (§10.5) and its stated
 * context length in tokens (§9.5) — one fetch feeds both answers. */
type CatalogEntry = Readonly<{ modalities: readonly string[]; context?: number }>

/** §10.5: the catalog's modality names, narrowed to what this chat
 * dialect can carry end-to-end — the zoo also lists "video", but the
 * wire has no shape for it, so a video-capable model still reads
 * text-only here and the descriptor stays compact. */
const CATALOG_MODALITIES: Readonly<{ [name: string]: string }> = {
  image: "image/*",
  audio: "audio/*",
  file: "application/pdf",
}

export class OpenRouterChat implements Model {
  private readonly client: OpenAI
  private readonly log: Log
  private readonly baseURL: string
  private catalog: Promise<ReadonlyMap<string, CatalogEntry>> | undefined

  constructor(config: OpenRouterConfig) {
    this.baseURL = config.baseURL ?? "https://openrouter.ai/api/v1"
    this.client = new OpenAI({ apiKey: config.apiKey, baseURL: this.baseURL })
    this.log = config.log ?? SILENT
  }

  /** §9.5: the same catalog states each model's context length — the
   * zoo's own number, so the window wall follows `model/config` by
   * construction; an unlisted model declares nothing. */
  async contextWindow(ref: Readonly<{ provider: string; model: string }>): Promise<number | undefined> {
    this.catalog ??= this.fetchCatalog()
    return (await this.catalog).get(ref.model)?.context
  }

  /** §10.5: the zoo states its own modalities — the provider catalog's
   * `input_modalities` for the selected model, fetched once and cached
   * for the adapter's lifetime; an unreachable catalog degrades to
   * text-only, is logged, and re-asks on the next pass. */
  async modalities(ref: Readonly<{ provider: string; model: string }>): Promise<readonly string[]> {
    this.catalog ??= this.fetchCatalog()
    return (await this.catalog).get(ref.model)?.modalities ?? []
  }

  private async fetchCatalog(): Promise<ReadonlyMap<string, CatalogEntry>> {
    try {
      // Awaited inside Step compose: a blackholed catalog must fail
      // fast into the text-only degrade, never stall the pass.
      const response = await fetch(`${this.baseURL}/models`, { signal: AbortSignal.timeout(10_000) })
      if (!response.ok) throw new Error(`/models -> ${response.status}`)
      const body = (await response.json()) as Readonly<{
        data?: readonly Readonly<{ id?: string; context_length?: number; architecture?: Readonly<{ input_modalities?: readonly string[] }> }>[]
      }>
      const map = new Map<string, CatalogEntry>()
      for (const entry of body.data ?? []) {
        if (typeof entry.id !== "string") continue
        const names = entry.architecture?.input_modalities ?? []
        const modalities = names.flatMap((name) => (CATALOG_MODALITIES[name] === undefined ? [] : [CATALOG_MODALITIES[name] as string]))
        const context = typeof entry.context_length === "number" && Number.isFinite(entry.context_length) && entry.context_length > 0 ? entry.context_length : undefined
        if (modalities.length > 0 || context !== undefined) map.set(entry.id, { modalities, ...(context === undefined ? {} : { context }) })
      }
      this.log.info("model catalog", { models: map.size })
      return map
    } catch (cause) {
      this.log.warn("model catalog unreachable — modalities degrade to text-only", { cause: cause instanceof Error ? cause.message : String(cause) })
      this.catalog = undefined // the next ask retries; a dead catalog is never cached
      return new Map()
    }
  }

  generate(config: ModelConfig, context: ModelContext, signal: AbortSignal): AsyncIterable<ModelEvent> {
    const log = this.log
    // §17.1: the MiniMax absorber is this zoo's own — it wraps the shared
    // prologue's folded events, never a second prologue.
    const wrap = config.model.model.toLowerCase().includes("minimax")
      ? (events: AsyncIterable<ModelEvent>) =>
          recoverMiniMaxToolText(
            events,
            context.tools,
            (calls) => log.warn("recovered minimax text tool calls", { calls }),
            (sample) => log.warn("minimax tool text refused strict reading — a new leak shape", { sample }),
          )
      : undefined
    return runChat(this.client, config, context, signal, log, new DeltaFold(openRouterLead), wrap)
  }
}
