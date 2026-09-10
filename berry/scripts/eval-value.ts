import { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeJson, isJsonObject, jsonObject, type Json } from "../utils/json.ts"
import type { Context, ContextMessage } from "../model.ts"
import { parseJson } from "../utils/parse-json.cjs"
import { canonicalized, reference, resolveReference, shortSpellings, shortened } from "../processor/references.ts"

/** Scripted evaluators consume the result selected by the message's actual call. */
export type ResultMessage = Extract<ContextMessage, { call: string }>

/** A routine receipt closes the native exchange, but carries no computed value. */
export const isResultMessage = (message: ContextMessage): message is ResultMessage => {
  if (!("call" in message)) return false
  const first = message.content[0]
  return first?.kind === "text" && Object.hasOwn(jsonObject(parseJson(first.text), "invocation evidence"), "result")
}

export const resultMessages = (context: Context): readonly ResultMessage[] => context.messages.filter(isResultMessage)

export const pendingCalls = (context: Context) => {
  const completed = new Set(resultMessages(context).map(message => message.call))
  return context.messages.flatMap(message => message.role === "assistant" ? message.calls ?? [] : []).filter(call => !completed.has(call.id))
}

export const presentedResult = (message: ResultMessage): Readonly<Record<string, Json>> => {
  const first = message.content[0]
  if (first?.kind !== "text") throw new Error("result presentation is not text")
  const evidence = jsonObject(parseJson(first.text), "result presentation")
  if (evidence.invocation !== message.call) throw new Error("result presentation belongs to another invocation")
  const result = jsonObject(evidence.result, "returned Block")
  // The window speaks short: the presentation spells the address short where unique; the message names it whole.
  if (typeof result.address !== "string" || !message.address.startsWith(result.address)) throw new Error("result presentation names another Block")
  return { ...result, address: message.address }
}

/** The whole address a spelling in the window names, for tests that read addresses out of window text. */
export const whole = (context: Context, spelling: string): Address => {
  const address = resolveReference(context.addresses, spelling)
  if (address === undefined) throw new Error(`no visible Block is named by ${spelling}`)
  return address
}

/** Whether two spellings name the same Block in this window, whichever spelling each uses: the window may spell
 * one address short in one place and whole in another. */
export const sameReference = (context: Context, left: Json | undefined, right: Json | undefined): boolean =>
  typeof left === "string" && typeof right === "string" && canonicalized(context.addresses, left) === canonicalized(context.addresses, right)

/** The spelling the window gives a visible address: short where its prefix is unique, else whole. */
/** The argument the system text pins for the frame, as spelled there; undefined for an empty argument. */
export const pinnedArgument = (context: Context): string | undefined => {
  const at = context.system.indexOf("\n\nThe argument of this invocation")
  if (at < 0) return undefined
  const section = context.system.slice(at)
  return blockPayload(section)
}
/** The pinned argument as a value: JSON when it parses, else the spelled text, and {} when nothing is pinned. */
export const argumentOf = (context: Context): Json => {
  const spelled = pinnedArgument(context)
  if (spelled === undefined) return {}
  try { return parseJson(spelled) as Json } catch { return spelled }
}

export const spelled = (context: Context, address: Address): string => shortened(shortSpellings(context.addresses), reference(address))

/** Fixture readers unwrap presentation boundaries, never use their text as authority. */
export const blockPayload = (text: string): string => {
  const start = text.indexOf("\n<content>\n")
  const end = text.lastIndexOf("\n</content>\n</berry_block>")
  if (start < 0 || end < start) throw new Error("presentation has no content boundary")
  return text.slice(start + "\n<content>\n".length, end)
}

export const systemOf = (context: Context): string => {
  const end = context.system.indexOf("\n\nThe argument of this invocation")
  return blockPayload(end < 0 ? context.system : context.system.slice(0, end))
}

/** A JSON value as the window spells it: every whole visible reference in its strings shortened, as call
 * arguments and result presentations are spelled; keys and other scalars stand as they are. */
export const spoken = (context: Context, value: Json): Json => {
  const spellings = shortSpellings(context.addresses)
  const speak = (held: Json): Json =>
    typeof held === "string" ? shortened(spellings, held)
    : Array.isArray(held) ? held.map(speak)
    : isJsonObject(held) ? Object.fromEntries(Object.entries(held).map(([key, item]) => [key, speak(item)]))
    : held
  return speak(value)
}

/** Task oracles interpret final speech; the runtime never parses it as JSON. */
export const speechValue = (value: Json): Json => {
  for (let depth = 0; depth < 8; depth += 1) {
    if (Array.isArray(value) && value.length > 0 && value.every(part => isJsonObject(part) && Object.keys(part).length === 1 && typeof part.text === "string")) {
      value = value.map(part => (part as { text: string }).text).join("\n")
    }
    if (Array.isArray(value)) {
      const objects = value.filter(isJsonObject)
      if (objects.length === 1 && value.every(item => typeof item === "string" || item === objects[0])) value = objects[0]!
    }
    if (typeof value !== "string") break
    const text = value
    try {
      // Explanations and fenced JSON may precede the final answer paragraph.
      // This is an oracle reading convention, never a runtime value coercion.
      const last = value.trim().split(/\n\s*\n/).at(-1)!
      if (last !== value.trim() && (/^(?:[\[{"\d]|-\d|true\b|false\b|null\b)/.test(last) || /^sha256:[0-9a-f]{12,64}$/.test(last))) {
        const answer = parseJson(last) as Json
        if (typeof answer !== "string" || last.startsWith('"') || /^sha256:[0-9a-f]{12,64}$/.test(answer)) {
          value = answer
          continue
        }
      }
      // One explicit JSON fence is stronger evidence of structure than repair
      // of its surrounding prose, which can otherwise become an array of words.
      const fences = [...value.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n```/g)]
      if (fences.length === 1) {
        value = parseJson(fences[0]![1]!) as Json
        continue
      }
      const parsed = parseJson(value) as Json
      if (parsed === value) break
      value = parsed
    } catch {
      // A final object may be surrounded by prose without paragraph breaks.
      // Bound candidate work and require an object, not repaired prose text.
      const starts = [...text.matchAll(/\{(?=\s*")/g)].slice(-64)
      let object: Json | undefined
      for (const match of starts) {
        try {
          const candidate = parseJson(text.slice(match.index, text.lastIndexOf("}") + 1)) as Json
          if (isJsonObject(candidate)) { object = candidate; break }
        } catch { /* This opening belongs to prose or an earlier example. */ }
      }
      if (object === undefined) break
      value = object
    }
  }
  return value
}

/** Follow only an actually carried reference, never an unbound printed hash. */
export const evalValue = (memory: Memory, address: Address): Json => {
  let block = memory.get(address)!
  for (let depth = 0; depth < 8; depth += 1) {
    const value = speechValue(decodeJson(block.data()))
    const edge = typeof value === "string" ? block.edges.find(edge => `sha256:${edge}` === value) : undefined
    if (edge === undefined) return value
    block = memory.get(edge)!
  }
  throw new Error("evaluation value exceeds eight handoffs")
}
