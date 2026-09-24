import { Address } from "../history/address.ts"
import { Block } from "../history/block.ts"
import { canonicalBytes, isJsonObject, parseCanonical, type Json } from "../history/canonical.ts"
import { STATUSES, type Status } from "../runner/outcome.ts"

/** Something that arrived: the argument, or a message with the source the runner stamped on it. */
export type UserItem = Readonly<{ kind: "user"; content: Address; source: string | undefined }>

export type ToolCall = Readonly<{ id: string; name: string; arguments: Address }>

/** A generator's answer, exactly as its adapter decoded it: text, tool calls, why it finished, and the model and
 * provider the response reports (OpenTelemetry `gen_ai.response.finish_reasons`, `gen_ai.response.model`,
 * `gen_ai.provider.name`). */
export type AssistantItem = Readonly<{ kind: "assistant"; text: string | undefined; calls: readonly ToolCall[]; finishReason: string; model: string | undefined; provider: string | undefined }>

/** The result of one tool call, matched to the model's own call id (Anthropic `tool_result`, OpenAI
 * `function_call_output` with its `call_id`). */
export type ToolResultItem = Readonly<{ kind: "tool_result"; callId: string; status: Status; content: Address | undefined }>

export type Item = UserItem | AssistantItem | ToolResultItem

/** What one model is shown in one step, vendor-neutral. Every part is by address, so a folded item stays
 * reachable and consecutive steps share their prefix byte for byte. */
export type Context = Readonly<{
  instructions: Address | undefined
  tools: readonly Address[]
  items: Address | undefined
  outputSchema: Json | undefined
  effort: string | undefined
}>

const text = (address: Address | undefined): Json => address?.toString() ?? null
const optional = <T>(value: T | undefined): T[] => value === undefined ? [] : [value]

export const itemBlock = (item: Item): Block => {
  switch (item.kind) {
    case "user":
      return new Block(canonicalBytes({ user: { content: text(item.content), source: item.source ?? null } }), [item.content])
    case "assistant":
      return new Block(canonicalBytes({
        assistant: {
          text: item.text ?? null,
          calls: item.calls.map(call => ({ id: call.id, name: call.name, arguments: call.arguments.toString() })),
          finish_reason: item.finishReason,
          model: item.model ?? null,
          provider: item.provider ?? null,
        },
      }), item.calls.map(call => call.arguments))
    case "tool_result":
      return new Block(canonicalBytes({ tool_result: { call_id: item.callId, status: item.status, content: text(item.content) } }), optional(item.content))
  }
}

type Body = { readonly [key: string]: Json }

const body = (block: Block, kinds: readonly string[]): [string, Body] => {
  const value = parseCanonical(block.data())
  const [kind, ...rest] = isJsonObject(value) ? Object.keys(value) : []
  const fields = isJsonObject(value) && kind !== undefined ? value[kind] : undefined
  if (kind === undefined || rest.length > 0 || !kinds.includes(kind) || !isJsonObject(fields)) throw new Error(`block ${block.address} is not a ${kinds.join(" or ")}`)
  return [kind, fields]
}
const address = (value: Json | undefined): Address => Address.parse(String(value))
const maybe = (value: Json | undefined): Address | undefined => value === null || value === undefined ? undefined : address(value)
const string = (value: Json | undefined, what: string): string => {
  if (typeof value !== "string") throw new Error(`${what} is not a string`)
  return value
}

export const decodeItem = (block: Block): Item => {
  const [kind, fields] = body(block, ["user", "assistant", "tool_result"])
  const item = ((): Item => {
    switch (kind) {
      case "user":
        return { kind, content: address(fields["content"]), source: fields["source"] === null ? undefined : string(fields["source"], "a source") }
      case "assistant": {
        const calls = fields["calls"]
        if (!Array.isArray(calls)) throw new Error(`block ${block.address} is not an assistant item`)
        return {
          kind,
          text: fields["text"] === null ? undefined : string(fields["text"], "an answer's text"),
          calls: calls.map(call => {
            if (!isJsonObject(call)) throw new Error("a tool call is not an object")
            return { id: string(call["id"], "a call id"), name: string(call["name"], "a tool name"), arguments: address(call["arguments"]) }
          }),
          finishReason: string(fields["finish_reason"], "a finish reason"),
          model: fields["model"] === null ? undefined : string(fields["model"], "a model"),
          provider: fields["provider"] === null ? undefined : string(fields["provider"], "a provider"),
        }
      }
      default: {
        const status = string(fields["status"], "a status") as Status
        if (!STATUSES.includes(status)) throw new Error(`${status} is not a status`)
        return { kind: "tool_result", callId: string(fields["call_id"], "a call id"), status, content: maybe(fields["content"]) }
      }
    }
  })()
  if (!itemBlock(item).equals(block)) throw new Error(`block ${block.address} is not an item's canonical encoding`)
  return item
}

/** One link of the item chain: the items a step appended after the chain it continues. */
export const itemsBlock = (previous: Address | undefined, entries: readonly Address[]): Block =>
  new Block(canonicalBytes({ items: { previous: text(previous), entries: entries.map(String) } }), [...optional(previous), ...entries])

/** Every item of a chain in order. The walk is iterative, so a long conversation cannot exhaust the stack. */
export const materialize = (read: (address: Address) => Block | undefined, items: Address | undefined): Item[] => {
  const links: Address[][] = []
  for (let at = items; at !== undefined;) {
    const block = read(at)
    if (block === undefined) throw new Error(`the item chain reaches absent block ${at}`)
    const [, fields] = body(block, ["items"])
    const entries = fields["entries"]
    if (!Array.isArray(entries)) throw new Error(`block ${at} is not an item chain link`)
    links.push(entries.map(entry => address(entry)))
    at = maybe(fields["previous"])
  }
  return links.reverse().flat().map(entry => {
    const block = read(entry)
    if (block === undefined) throw new Error(`the item chain names absent item ${entry}`)
    return decodeItem(block)
  })
}

export const contextBlock = (context: Context): Block => new Block(canonicalBytes({
  context: {
    instructions: text(context.instructions),
    tools: context.tools.map(String),
    items: text(context.items),
    output_schema: context.outputSchema ?? null,
    effort: context.effort ?? null,
  },
}), [...optional(context.instructions), ...context.tools, ...optional(context.items)])

export const decodeContext = (block: Block): Context => {
  const [, fields] = body(block, ["context"])
  const tools = fields["tools"]
  if (!Array.isArray(tools)) throw new Error(`block ${block.address} is not a context`)
  const context: Context = {
    instructions: maybe(fields["instructions"]),
    tools: tools.map(tool => address(tool)),
    items: maybe(fields["items"]),
    outputSchema: fields["output_schema"] === null ? undefined : fields["output_schema"],
    effort: fields["effort"] === null ? undefined : string(fields["effort"], "an effort"),
  }
  if (!contextBlock(context).equals(block)) throw new Error(`block ${block.address} is not a context's canonical encoding`)
  return context
}
