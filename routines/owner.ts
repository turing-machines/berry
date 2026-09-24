import { Address } from "../machine/history/address.ts"
import { Block } from "../machine/history/block.ts"
import { canonicalBytes, canonicalOrUndefined, isJsonObject, parseCanonical, type Json } from "../machine/history/canonical.ts"
import type { Owner, Outgoing, StepInput, StepOutput } from "../machine/runner/ports.ts"
import { readText, textBlock, Tool } from "../machine/components/tool.ts"
import { mismatches } from "../machine/components/schema.ts"
import { contextBlock, decodeItem, itemBlock, itemsBlock, type AssistantItem } from "../machine/compile/context.ts"
import type { Routine } from "./routine.ts"

/** A tool call this owner made in its previous step, by slot, with the model's id for it. A started call's
 * result is a receipt naming the new session. */
type Pending = Readonly<{ slot: number; id: string; start: boolean }>

/** What a step cannot derive from its inbox: the conversation so far, which slot holds the model call, which
 * slots hold tool calls, and messages that arrived while calls were open. */
type State = Readonly<{ items: Address | undefined; model: number | undefined; pending: readonly Pending[]; deferred: readonly Address[] }>

const EMPTY: State = { items: undefined, model: undefined, pending: [], deferred: [] }

const json = (value: Json): Block => new Block(canonicalBytes(value), [])

const stateBlock = (state: State): Block => new Block(canonicalBytes({
  routine: {
    items: state.items?.toString() ?? null,
    model: state.model ?? null,
    pending: state.pending.map(entry => ({ slot: entry.slot, id: entry.id, start: entry.start })),
    deferred: state.deferred.map(String),
  },
}), [...(state.items === undefined ? [] : [state.items]), ...state.deferred])

const readState = (block: Block): State => {
  const value = parseCanonical(block.data())
  const body = isJsonObject(value) ? value["routine"] : undefined
  if (!isJsonObject(body) || !Array.isArray(body["pending"]) || !Array.isArray(body["deferred"])) throw new Error(`block ${block.address} is not a routine's state`)
  const state: State = {
    items: body["items"] === null ? undefined : Address.parse(String(body["items"])),
    model: body["model"] === null ? undefined : Number(body["model"]),
    pending: body["pending"].map(entry => {
      if (!isJsonObject(entry)) throw new Error("a pending call is not an object")
      return { slot: Number(entry["slot"]), id: String(entry["id"]), start: entry["start"] === true }
    }),
    deferred: body["deferred"].map(entry => Address.parse(String(entry))),
  }
  if (!stateBlock(state).equals(block)) throw new Error(`block ${block.address} is not a routine state's canonical encoding`)
  return state
}

/** The built-in `start`, offered with the routines this routine may start. The model names a routine, never an
 * address, and passes its argument as text, which is read as JSON when the routine declares an input. */
const startTool = (routines: readonly string[]): Tool => new Tool({
  name: "start",
  description: "Start one of your routines as a separate task and continue at once. Its final answer arrives later as a message.",
  inputSchema: {
    type: "object",
    required: ["routine"],
    properties: {
      routine: { type: "string", enum: [...routines] },
      argument: { type: "string", description: "The routine's argument: text, or JSON text when the routine takes an object." },
    },
    additionalProperties: false,
  },
})

/** A tool without an `input_schema` is offered with one optional `text` parameter, which becomes its text argument. */
const textArgument = (block: Block): string => {
  const value = canonicalOrUndefined(block.data())
  if (value === undefined) return readText(block) ?? ""
  return isJsonObject(value) && typeof value["text"] === "string" ? value["text"] : ""
}

/** Runs a routine on the model its frontmatter selects, calling that model with a compiled context.
 * - On a generator the routine converses. Each tool call the model asks for is a call to that tool, and the owner
 *   waits until every call it made has settled, so results always follow the answer that asked for them and
 *   messages that arrive meanwhile follow both.
 * - On any other class the model answers once, and its answer, checked against the routine's `output_schema`, is
 *   the return. */
export class RoutineOwner implements Owner {
  readonly #routine: Routine
  readonly #model: Address
  readonly #tools: ReadonlyMap<string, Tool>
  readonly #start: Tool | undefined
  readonly #instructions: Block

  /** `tools` are the tool definitions the routine's names resolved to; `startable` names those that are routines. */
  constructor(routine: Routine, model: Address, tools: readonly Tool[], startable: readonly string[] = []) {
    const name = routine.tool.name
    const byName = new Map(tools.map(tool => [tool.name, tool]))
    if (byName.size !== tools.length || byName.has("start")) throw new Error(`routine ${name} is offered two tools with one name`)
    const missing = routine.tools.find(tool => tool !== "start" && !byName.has(tool))
    if (missing !== undefined) throw new Error(`routine ${name} lists ${missing}, which no offered tool is named`)
    const stray = startable.find(tool => !byName.has(tool))
    if (stray !== undefined) throw new Error(`routine ${name} could start ${stray}, which it does not list`)
    if (routine.tools.includes("start") && startable.length === 0) throw new Error(`routine ${name} lists start, but none of its tools is a routine`)
    this.#routine = routine
    this.#model = model
    this.#tools = byName
    this.#start = routine.tools.includes("start") ? startTool(startable) : undefined
    this.#instructions = textBlock(routine.text)
  }

  /** What a session of this routine asks from its caller's permissions: its model and its tools. */
  get wants(): readonly Address[] {
    return [this.#model, ...[...this.#tools.values()].map(tool => tool.address)]
  }

  ready(input: StepInput): boolean {
    return input.open.length === 0
  }

  step(input: StepInput): StepOutput {
    const read = (address: Address | undefined): Block => {
      const block = address === undefined ? undefined : input.read(address)
      if (block === undefined) throw new Error(`the routine needs absent block ${address}`)
      return block
    }
    const state = input.state === undefined ? EMPTY : readState(read(input.state))
    const blocks: Block[] = []
    const add = (block: Block): Address => {
      blocks.push(block)
      return block.address
    }
    const appended: Address[] = []
    const deferred = [...state.deferred]
    const outgoing: Outgoing[] = []
    const pending: Pending[] = []
    let answer: AssistantItem | undefined

    // The argument is rendered once, as the first user message; an empty text argument renders nothing.
    if (input.last === undefined && read(input.argument).dataSize > 0) appended.push(add(itemBlock({ kind: "user", content: input.argument, source: undefined })))
    for (const arrival of input.inbox) {
      if (arrival.kind === "message") {
        deferred.push(add(itemBlock({ kind: "user", content: arrival.content, source: arrival.source })))
        continue
      }
      if (!Address.same(arrival.call.step, input.last)) throw new Error(`result ${arrival.call} answers a call of an earlier step`)
      if (arrival.call.slot === state.model) {
        if (arrival.outcome.status !== "completed") throw new Error(`the model call ended with status ${arrival.outcome.status}`)
        if (!this.#routine.converses) return { state: input.state!, blocks, return: this.#answer(read(arrival.outcome.value)) }
        const item = decodeItem(read(arrival.outcome.value))
        if (item.kind !== "assistant") throw new Error(`the model answered with a ${item.kind} item`)
        answer = item
        appended.push(arrival.outcome.value!)
        for (const call of item.calls) {
          if (call.name === "start" && this.#start !== undefined) {
            const started = this.#started(read(call.arguments))
            if (started instanceof Block) {
              appended.push(add(itemBlock({ kind: "tool_result", callId: call.id, status: "failed", content: add(started) })))
              continue
            }
            pending.push({ slot: outgoing.length, id: call.id, start: true })
            outgoing.push({ call: started.call, argument: add(started.argument), start: true })
            continue
          }
          const tool = this.#tools.get(call.name)
          if (tool === undefined) {
            appended.push(add(itemBlock({ kind: "tool_result", callId: call.id, status: "failed", content: add(json({ error: `no tool is named ${call.name}` })) })))
            continue
          }
          pending.push({ slot: outgoing.length, id: call.id, start: false })
          outgoing.push({ call: tool.address, argument: tool.inputSchema === undefined ? add(textBlock(textArgument(read(call.arguments)))) : call.arguments })
        }
        continue
      }
      const waiting = state.pending.find(entry => entry.slot === arrival.call.slot)
      if (waiting === undefined) throw new Error(`result ${arrival.call} answers no call this routine made`)
      // A started call's result is the new session's origin; the model is shown a receipt naming the session.
      const receipt = waiting.start && arrival.outcome.status === "completed" ? add(json({ started: arrival.outcome.value!.toString() })) : arrival.outcome.value
      appended.push(add(itemBlock({ kind: "tool_result", callId: waiting.id, status: arrival.outcome.status, content: receipt })))
    }

    const link = (): Address | undefined => appended.length === 0 ? state.items : add(itemsBlock(state.items, appended))
    if (outgoing.length > 0) {
      const items = link()
      return { state: add(stateBlock({ items, model: undefined, pending, deferred })), blocks, outgoing }
    }

    // Nothing is awaited: the answer ends the session, or stands in a root, or the model is asked again.
    const final = answer !== undefined && answer.calls.length === 0 && deferred.length === 0
    appended.push(...deferred)
    if (final && input.parent !== undefined) {
      const verdict = this.#final(answer!)
      if (verdict instanceof Block) {
        const items = link()
        return { state: add(stateBlock({ items, model: undefined, pending: [], deferred: [] })), blocks, return: add(verdict) }
      }
      appended.push(add(itemBlock({ kind: "user", content: add(verdict.refusal), source: undefined })))
    }
    const items = link()
    if ((final && input.parent === undefined) || items === undefined) return { state: add(stateBlock({ items, model: undefined, pending: [], deferred: [] })), blocks }
    const offered = [...this.#tools.values(), ...(this.#start === undefined ? [] : [this.#start])]
    for (const tool of offered) add(tool.block)
    const context = contextBlock({
      instructions: add(this.#instructions),
      tools: offered.map(tool => tool.address),
      items,
      outputSchema: this.#routine.tool.outputSchema,
      effort: this.#routine.model.effort,
    })
    return { state: add(stateBlock({ items, model: 0, pending: [], deferred: [] })), blocks: [...blocks, context], outgoing: [{ call: this.#model, argument: context.address }] }
  }

  /** The call a `start` asks for, or the reason it cannot be made, as a block the model reads. */
  #started(block: Block): Readonly<{ call: Address; argument: Block }> | Block {
    const value = canonicalOrUndefined(block.data())
    const routine = isJsonObject(value) && typeof value["routine"] === "string" ? this.#tools.get(value["routine"]) : undefined
    if (routine === undefined || !this.#startable(routine)) return json({ error: "start names no routine this routine may start" })
    const text = isJsonObject(value) && typeof value["argument"] === "string" ? value["argument"] : ""
    if (routine.inputSchema === undefined) return { call: routine.address, argument: textBlock(text) }
    try {
      return { call: routine.address, argument: json(JSON.parse(text) as Json) }
    } catch {
      // Unparsable text goes on as text, so admission refuses it with the tool's own reason.
      return { call: routine.address, argument: textBlock(text) }
    }
  }

  #startable(tool: Tool): boolean {
    const schema = this.#start?.inputSchema as { properties: { routine: { enum: readonly string[] } } } | undefined
    return schema?.properties.routine.enum.includes(tool.name) === true
  }

  /** A single answer as the routine's return. A model that answers once cannot be asked to correct itself, so an
   * answer outside the `output_schema` fails the session with the reason. */
  #answer(block: Block): Address {
    const schema = this.#routine.tool.outputSchema
    if (schema === undefined) return block.address
    const value = canonicalOrUndefined(block.data())
    const errors = value === undefined ? ["the answer is not canonical JSON"] : mismatches(schema, value)
    if (errors.length > 0) throw new Error(`the ${this.#routine.model.class} answered outside the routine's output_schema: ${errors.join("; ")}`)
    return block.address
  }

  /** The final answer as the routine's return, or a refusal that carries the reason and the schema back into the
   * same session so the model can correct itself within its budget. */
  #final(answer: AssistantItem): Block | Readonly<{ refusal: Block }> {
    const output = this.#routine.tool.outputSchema
    if (output === undefined) return textBlock(answer.text ?? "")
    let value: Json
    try {
      value = JSON.parse((answer.text ?? "").trim()) as Json
    } catch {
      return { refusal: json({ refused: "the final answer is not JSON", output_schema: output }) }
    }
    const errors = mismatches(output, value)
    return errors.length === 0 ? json(value) : { refusal: json({ refused: errors.join("; "), output_schema: output }) }
  }
}
