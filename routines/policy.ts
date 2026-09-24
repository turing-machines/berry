import { Address } from "../machine/history/address.ts"
import { Block } from "../machine/history/block.ts"
import { canonicalBytes, canonicalOrUndefined, isJsonObject, parseCanonical, type Json } from "../machine/history/canonical.ts"
import type { Policy, Outgoing, StepInput, StepOutput } from "../machine/runner/ports.ts"
import { readText, textBlock, Tool } from "../machine/components/tool.ts"
import { mismatches } from "../machine/components/schema.ts"
import { contextBlock, decodeItem, itemBlock, itemsBlock, type AssistantItem } from "../machine/compile/context.ts"
import type { Routine } from "./routine.ts"

/** A tool call this policy made in its previous step, by slot, with the model's id for it. A started call's
 * result is a receipt naming the new session. */
type Pending = Readonly<{ slot: number; id: string; start: boolean }>

/** A final answer waiting for its Stop hooks: the answer, the return it would make (none for a root, whose answer
 * stands), and the slot of each hook's call. */
type Stopping = Readonly<{ answer: Address; value: Address | undefined; hooks: ReadonlyArray<Readonly<{ slot: number; name: string }>> }>

/** What a step cannot derive from its inbox: the conversation so far, which slot holds the model call, which
 * slots hold tool calls, messages that arrived while calls were open, a final answer waiting for its Stop hooks,
 * and whether the routine is working on because a Stop hook blocked it. */
type State = Readonly<{
  items: Address | undefined
  model: number | undefined
  pending: readonly Pending[]
  deferred: readonly Address[]
  stopping: Stopping | undefined
  continued: boolean
}>

const EMPTY: State = { items: undefined, model: undefined, pending: [], deferred: [], stopping: undefined, continued: false }

const json = (value: Json): Block => new Block(canonicalBytes(value), [])
const text = (address: Address | undefined): Json => address?.toString() ?? null
const maybe = (value: Json | undefined): Address | undefined => value === null || value === undefined ? undefined : Address.parse(String(value))

const stateBlock = (state: State): Block => new Block(canonicalBytes({
  routine: {
    items: text(state.items),
    model: state.model ?? null,
    pending: state.pending.map(entry => ({ slot: entry.slot, id: entry.id, start: entry.start })),
    deferred: state.deferred.map(String),
    stopping: state.stopping === undefined ? null : {
      answer: state.stopping.answer.toString(),
      value: text(state.stopping.value),
      hooks: state.stopping.hooks.map(hook => ({ slot: hook.slot, name: hook.name })),
    },
    continued: state.continued,
  },
}), [
  ...(state.items === undefined ? [] : [state.items]),
  ...state.deferred,
  ...(state.stopping === undefined ? [] : [state.stopping.answer, ...(state.stopping.value === undefined ? [] : [state.stopping.value])]),
])

const readState = (block: Block): State => {
  const value = parseCanonical(block.data())
  const body = isJsonObject(value) ? value["routine"] : undefined
  if (!isJsonObject(body) || !Array.isArray(body["pending"]) || !Array.isArray(body["deferred"])) throw new Error(`block ${block.address} is not a routine's state`)
  const stopping = body["stopping"]
  const state: State = {
    items: maybe(body["items"]),
    model: body["model"] === null ? undefined : Number(body["model"]),
    pending: body["pending"].map(entry => {
      if (!isJsonObject(entry)) throw new Error("a pending call is not an object")
      return { slot: Number(entry["slot"]), id: String(entry["id"]), start: entry["start"] === true }
    }),
    deferred: body["deferred"].map(entry => Address.parse(String(entry))),
    stopping: !isJsonObject(stopping) || !Array.isArray(stopping["hooks"]) ? undefined : {
      answer: Address.parse(String(stopping["answer"])),
      value: maybe(stopping["value"]),
      hooks: stopping["hooks"].map(hook => {
        if (!isJsonObject(hook)) throw new Error("a hook call is not an object")
        return { slot: Number(hook["slot"]), name: String(hook["name"]) }
      }),
    },
    continued: body["continued"] === true,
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

/** A Stop hook's decision, read as Claude Code reads one: `decision: "block"` with a `reason` keeps the routine
 * working. Anything else, including a failed hook or a malformed answer, lets it stop: a hook's own error never
 * blocks. */
const blocking = (block: Block | undefined): string | undefined => {
  const value = block === undefined ? undefined : canonicalOrUndefined(block.data())
  if (!isJsonObject(value) || value["decision"] !== "block") return undefined
  const reason = value["reason"]
  return typeof reason === "string" && reason.trim().length > 0 ? reason : undefined
}

/** Runs a routine on the model its frontmatter selects, calling that model with a compiled context.
 * - On a generator the routine converses. Each tool call the model asks for is a call to that tool, and the policy
 *   waits until every call it made has settled, so results always follow the answer that asked for them and
 *   messages that arrive meanwhile follow both. When the model gives a final answer, the routine's Stop hooks are
 *   called with it; a hook that blocks sends its reason into the same session, and the model works on.
 * - On any other class the model answers once, and its answer, checked against the routine's `output_schema`, is
 *   the return. */
export class RoutinePolicy implements Policy {
  readonly #routine: Routine
  readonly #model: Address
  readonly #tools: ReadonlyMap<string, Tool>
  readonly #start: Tool | undefined
  readonly #stopHooks: readonly Tool[]
  readonly #instructions: Block

  /** `tools` are the tool definitions the routine's names resolved to; `startable` names those that are routines;
   * `stopHooks` are the tools its `Stop` hooks resolved to. */
  constructor(routine: Routine, model: Address, tools: readonly Tool[], startable: readonly string[] = [], stopHooks: readonly Tool[] = []) {
    const name = routine.tool.name
    const byName = new Map(tools.map(tool => [tool.name, tool]))
    if (byName.size !== tools.length || byName.has("start")) throw new Error(`routine ${name} is offered two tools with one name`)
    const missing = routine.tools.find(tool => tool !== "start" && !byName.has(tool))
    if (missing !== undefined) throw new Error(`routine ${name} lists ${missing}, which no offered tool is named`)
    const stray = startable.find(tool => !byName.has(tool))
    if (stray !== undefined) throw new Error(`routine ${name} could start ${stray}, which it does not list`)
    if (routine.tools.includes("start") && startable.length === 0) throw new Error(`routine ${name} lists start, but none of its tools is a routine`)
    const declared = routine.hooks.Stop ?? []
    if (stopHooks.length !== declared.length || stopHooks.some((hook, at) => hook.name !== declared[at])) throw new Error(`routine ${name} is given Stop hooks other than it declares`)
    this.#routine = routine
    this.#model = model
    this.#tools = byName
    this.#start = routine.tools.includes("start") ? startTool(startable) : undefined
    this.#stopHooks = stopHooks
    this.#instructions = textBlock(routine.text)
  }

  /** What a session of this routine asks from its caller's permissions: its model, its tools and its hooks. */
  get wants(): readonly Address[] {
    return [this.#model, ...[...this.#tools.values(), ...this.#stopHooks].map(tool => tool.address)]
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
    const blocked: Array<Readonly<{ name: string; reason: string }>> = []
    let answer: Readonly<{ item: AssistantItem; address: Address }> | undefined

    // The argument is rendered once, as the first user message; an empty text argument renders nothing.
    if (input.last === undefined && read(input.argument).dataSize > 0) appended.push(add(itemBlock({ kind: "user", content: input.argument, source: undefined })))
    for (const arrival of input.inbox) {
      if (arrival.kind === "message") {
        deferred.push(add(itemBlock({ kind: "user", content: arrival.content, source: arrival.source })))
        continue
      }
      if (!Address.same(arrival.call.step, input.last)) throw new Error(`result ${arrival.call} answers a call of an earlier step`)
      if (arrival.call.slot === state.model) {
        if (arrival.outcome.status !== "completed") {
          const after = state.continued ? " after a Stop hook blocked the answer, which stands in the history" : ""
          throw new Error(`the model call ended with status ${arrival.outcome.status}${after}`)
        }
        if (!this.#routine.converses) return { state: input.state!, blocks, return: this.#answer(read(arrival.outcome.value)) }
        const item = decodeItem(read(arrival.outcome.value))
        if (item.kind !== "assistant") throw new Error(`the model answered with a ${item.kind} item`)
        answer = { item, address: arrival.outcome.value! }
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
      const hook = state.stopping?.hooks.find(entry => entry.slot === arrival.call.slot)
      if (hook !== undefined) {
        const reason = arrival.outcome.status === "completed" ? blocking(arrival.outcome.value === undefined ? undefined : read(arrival.outcome.value)) : undefined
        if (reason !== undefined) blocked.push({ name: hook.name, reason })
        continue
      }
      const waiting = state.pending.find(entry => entry.slot === arrival.call.slot)
      if (waiting === undefined) throw new Error(`result ${arrival.call} answers no call this routine made`)
      // A started call's result is the new session's origin; the model is shown a receipt naming the session.
      const receipt = waiting.start && arrival.outcome.status === "completed" ? add(json({ started: arrival.outcome.value!.toString() })) : arrival.outcome.value
      appended.push(add(itemBlock({ kind: "tool_result", callId: waiting.id, status: arrival.outcome.status, content: receipt })))
    }

    const link = (): Address | undefined => appended.length === 0 ? state.items : add(itemsBlock(state.items, appended))
    const settle = (items: Address | undefined, rest: Partial<State> = {}): Address => add(stateBlock({ ...EMPTY, items, continued: state.continued, ...rest }))
    if (outgoing.length > 0) return { state: settle(link(), { pending, deferred }), blocks, outgoing }

    // The Stop hooks have decided on a waiting final answer. With no block and nothing new, the answer ends the
    // session or stands in a root. A block sends each reason into the same session, and the model works on.
    let continued = state.continued
    if (state.stopping !== undefined) {
      if (blocked.length === 0 && deferred.length === 0) {
        if (state.stopping.value !== undefined) return { state: settle(link(), { continued: false }), blocks, return: state.stopping.value }
        return { state: settle(link(), { continued: false }), blocks }
      }
      for (const { name, reason } of blocked) appended.push(add(itemBlock({ kind: "user", content: add(json({ hook_event_name: "Stop", hook: name, reason })), source: undefined })))
      continued = continued || blocked.length > 0
    }

    // Nothing is awaited: a final answer goes to the Stop hooks, ends the session, or stands in a root; otherwise
    // the model is asked again.
    const final = answer !== undefined && answer.item.calls.length === 0 && deferred.length === 0
    appended.push(...deferred)
    let value: Address | undefined
    if (final && input.parent !== undefined) {
      const verdict = this.#final(answer!.item)
      if (verdict instanceof Block) value = add(verdict)
      else appended.push(add(itemBlock({ kind: "user", content: add(verdict.refusal), source: undefined })))
    }
    const stops = final && (input.parent === undefined || value !== undefined)
    const items = link()
    if (stops && this.#stopHooks.length > 0) {
      const event = add(json({ hook_event_name: "Stop", goal: this.#goal(read(input.argument)), last_assistant_message: answer!.item.text ?? "", stop_hook_active: continued }))
      const hooks = this.#stopHooks.map((hook, slot) => ({ slot, name: hook.name }))
      return {
        state: settle(items, { stopping: { answer: answer!.address, value, hooks }, continued }),
        blocks,
        outgoing: this.#stopHooks.map(hook => ({ call: hook.address, argument: event })),
      }
    }
    if (stops && value !== undefined) return { state: settle(items, { continued: false }), blocks, return: value }
    if (stops || items === undefined) return { state: settle(items, { continued: false }), blocks }
    const offered = [...this.#tools.values(), ...(this.#start === undefined ? [] : [this.#start])]
    for (const tool of offered) add(tool.block)
    const context = contextBlock({
      instructions: add(this.#instructions),
      tools: offered.map(tool => tool.address),
      items,
      outputSchema: this.#routine.tool.outputSchema,
      effort: this.#routine.model.effort,
    })
    return { state: settle(items, { model: 0, continued }), blocks: [...blocks, context], outgoing: [{ call: this.#model, argument: context.address }] }
  }

  /** The goal a Stop hook judges against: the routine's argument, as JSON when it is JSON and as text otherwise. */
  #goal(argument: Block): Json {
    return canonicalOrUndefined(argument.data()) ?? readText(argument) ?? ""
  }

  /** The call a `start` asks for, or the reason it cannot be made, as a block the model reads. */
  #started(block: Block): Readonly<{ call: Address; argument: Block }> | Block {
    const value = canonicalOrUndefined(block.data())
    const routine = isJsonObject(value) && typeof value["routine"] === "string" ? this.#tools.get(value["routine"]) : undefined
    if (routine === undefined || !this.#startable(routine)) return json({ error: "start names no routine this routine may start" })
    const argument = isJsonObject(value) && typeof value["argument"] === "string" ? value["argument"] : ""
    if (routine.inputSchema === undefined) return { call: routine.address, argument: textBlock(argument) }
    try {
      return { call: routine.address, argument: json(JSON.parse(argument) as Json) }
    } catch {
      // Unparsable text goes on as text, so admission refuses it with the tool's own reason.
      return { call: routine.address, argument: textBlock(argument) }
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
