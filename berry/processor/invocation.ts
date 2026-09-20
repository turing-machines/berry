import { decodeJson, encodeJson, isJsonObject, jsonText, type Json } from "../utils/json.ts"
import { decodeUtf8 } from "../utils/utf8.ts"
import { boundedEditDistance } from "../utils/text.ts"
import { errorMessage } from "../utils/errors.cjs"
import { Address } from "../memory/address.ts"
import { Block } from "../memory/block.ts"
import type { Memory } from "../memory/memory.ts"
import { contextDescriptorAt, toolDefinition, toolDefinitionAddress } from "./context-descriptor.ts"
import type { Context, ToolDefinition } from "../model.ts"
import type { Invocation } from "./record.ts"
import { parseReference, reference, textReferences, resolveReference, canonicalized } from "./references.ts"
import { REFERENCE_PATTERN, REFERENCE_PREFIX } from "../utils/reference-text.ts"
import { FOLD_WORDS } from "./text.ts"

const CALL_OPERANDS = ["tool", "argument"] as const
export const CALL_NAME = "call"
/** The tool a line interrupts a session with; the machine reads a generation's batch for it at the task's door. */
export const INTERRUPT_NAME = "interrupt"

/** The raw call declaration stays constant even when descriptor reads change
 * named bindings. Its target is a visible reference, never a generated enum. */
export const callDefinition: ToolDefinition = toolDefinition({
  name: CALL_NAME,
  description: `Invoke a ContextDescriptor or connected tool by its visible ${REFERENCE_PREFIX}<Address>. A ContextDescriptor starts asynchronously with its own argument: the tool response acknowledges a running invocation, and a later machine event delivers its final result with the same invocation ID. Completion reports execution, not answer correctness. Do not repeat a running call to wait for it. Stop when no independent work remains; child completion resumes you, and your argument stays the first message. A connected tool returns its result directly. Use an available named tool when known. argument accepts any JSON value. An exact sha256:<Address> selects an existing Block; complete visible references inside text, objects and arrays derive edges. Standalone malformed references are errors.`,
  parameters: {
    type: "object",
    required: CALL_OPERANDS,
    additionalProperties: false,
    properties: {
      tool: { type: "string", pattern: REFERENCE_PATTERN },
      argument: {},
    },
  },
}, "call definition")

/** A reference is refused with its cause and only the roads that work: a reference to a Block the record holds
 * that left the window (a compaction moved the base) can be loaded by its address; a well-formed digest no Block
 * stands at, such as one a command printed (sha256sum, git), is not a reference at all, and the only road is to copy
 * one from where it stands (cobol-modernization 2026-09-09: a sha256sum digest was refused as "left the window
 * with a compaction" when no compaction had happened, and the road offered could not work). */
export const visibleAddress = (context: Context, value: Json | undefined, name: string, known?: (address: Address) => boolean): Address => {
  let reason: string
  const resolved = typeof value === "string" ? resolveReference(context.addresses, value) : undefined
  if (resolved !== undefined) return resolved
  try {
    const address = parseReference(value, name)
    reason = known !== undefined && !known(address)
      ? `${name} names no Block of the record: ${reference(address)}; a digest a command printed (sha256sum, git, a checksum) has the shape of a reference and is none, and a reference is only copied from where it stands in this window`
      : `${name} is not visible: ${reference(address)}; it stands in the record but not in this window (a compaction moves the base and earlier receipts leave the window): name what stands in the window, load it by that address, or observe it again`
  } catch (error) {
    reason = typeof value === "string" && new RegExp(REFERENCE_PATTERN).test(value) ? `${name} names no visible Block, or more than one, by its prefix: ${value}` : errorMessage(error)
  }
  const spelling = typeof value === "string" && value.startsWith(REFERENCE_PREFIX) ? value.slice(REFERENCE_PREFIX.length) : undefined
  const nearby = spelling === undefined ? [] : context.addresses.filter((candidate) => boundedEditDistance(spelling, candidate.slice(0, spelling.length), 2) <= 2)
  const hint = nearby.length === 1 ? ` A nearby visible reference is ${REFERENCE_PREFIX}${nearby[0]}.` : ""
  throw new Error(`${reason}.${hint} Copy the exact sha256: reference as it stands in this window: your argument, a tool result, the observation or the system text. Addresses are opaque: do not guess, increment, or repair their digits. Nothing was recorded; produce the response again with the intended visible reference.`)
}

export const argumentEdge = (memory: Memory, argument: Address, value: Json | undefined, name: string): Address => {
  const address = parseReference(value, name)
  const block = memory.get(argument)
  if (block === undefined) throw new Error(`${name} argument does not stand: ${argument}`)
  if (!block.edges.some((edge) => edge.equals(address))) throw new Error(`${name} names ${reference(address)}, which the argument Block does not carry as an edge; write the reference inside the argument object itself, since a materialized argument carries every complete reference it contains`)
  return address
}

/** Encoding is pure so historical call projection can verify the same value law. */
export const encodeValue = (value: Json, name = "value", check = (_value: string, _path: string): void => {}): Address | Block => {
  const data = encodeJson(value)
  const found: Address[] = []
  const visit = (held: Json, path: string): Address | undefined => {
    if (typeof held === "string") {
      const references = textReferences(held)
      for (const token of references) {
        check(token, path)
        found.push(parseReference(token, path))
      }
      return references.length === 1 && held === references[0] ? parseReference(held, path) : undefined
    }
    if (Array.isArray(held)) held.forEach((item, index) => visit(item, `${path}[${index}]`))
    else if (isJsonObject(held)) for (const [key, item] of Object.entries(held)) {
      visit(key, `${path} key`)
      visit(item, `${path}.${key}`)
    }
    return undefined
  }
  const selected = visit(value, name)
  return selected ?? new Block(data, found)
}

/** One value notation at host, invocation and store boundaries. */
export const appendValue = (memory: Memory, value: Json, name = "value", check = (value: string, path: string): void => {
  const address = parseReference(value, path)
  if (memory.get(address) === undefined) throw new Error(`${path} does not stand: ${address}`)
}): Address => {
  const encoded = encodeValue(value, name, check)
  return encoded instanceof Address ? encoded : memory.append(encoded.data(), encoded.edges)
}

/** The record keeps the whole address: every spoken reference the window resolves is spelled whole before the value
 * enters the record, so an argument's edges and its text agree whatever the model wrote. */
const canonicalValue = (context: Context, value: Json): Json =>
  typeof value === "string" ? canonicalized(context.addresses, value)
  : Array.isArray(value) ? value.map((item) => canonicalValue(context, item))
  : isJsonObject(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, canonicalValue(context, item)]))
  : value

export const materialize = (memory: Memory, context: Context, value: Json, name: string): Address => {
  // The window's fold marker is a reference to text the window did not show, never text: an argument that carries it
  // would write the notation as bytes.
  if (JSON.stringify(value).includes(FOLD_WORDS)) throw new Error(`${name} carries the window's fold marker ("[N ${FOLD_WORDS} sha256:...]"), the window's notation for text it did not show, not text: read the referenced value and supply complete arguments following this tool's schema`)
  return appendValue(memory, canonicalValue(context, value), name, (reference, path) => { visibleAddress(context, reference, path, (address) => memory.get(address) !== undefined) })
}

const isInvocationTarget = (memory: Memory, tools: ToolSet, address: Address): boolean =>
  tools.addressed(address) !== undefined || contextDescriptorAt(memory, address) !== undefined

/** The callable Blocks among the given addresses. Reading them reads every one of those Blocks and the system of
 * every descriptor, so a corrupted Block among them faults here rather than passing as a format mismatch. */
export const invocationTargets = (memory: Memory, tools: ToolSet, addresses: readonly string[]): readonly Address[] =>
  addresses.map(Address.parse).filter((address) => isInvocationTarget(memory, tools, address))

export const decodeInvocation = (memory: Memory, context: Context, tools: ToolSet, args: Readonly<Record<string, Json>>): Invocation => {
  exactArguments(args, CALL_OPERANDS)
  const tool = visibleAddress(context, args.tool, `${CALL_NAME}.tool`)
  if (!isInvocationTarget(memory, tools, tool)) {
    const candidates = invocationTargets(memory, tools, context.addresses)
    const hint = candidates.length === 1 ? ` The only visible callable reference is ${reference(candidates[0]!)}; use it only if it is your intended target.` : ""
    throw new Error(`call.tool is not callable: ${reference(tool)}. Expected a connected tool or valid ContextDescriptor.${hint} Invoke an available named tool directly when its name is known. No invocation was recorded.`)
  }
  return { kind: "invoke", tool, argument: materialize(memory, context, args.argument!, `${CALL_NAME}.argument`) }
}

export const encodeInvocation = (invocation: Invocation): Readonly<{ tool: string; args: Json }> => ({
  tool: CALL_NAME,
  args: { tool: reference(invocation.tool), argument: reference(invocation.argument) },
})

/** remainingMs is the run's remaining wall clock as the invocation starts, when the machine runs under a deadline;
 * batch is the number of invocations the same generation launched alongside, one when it launched this alone. */
export type ToolInvocation = Pick<Invocation, "tool" | "argument"> & Readonly<{ request: Address; slot: number; remainingMs?: number; batch?: number }>

/** Lines are 1-based and inclusive; byte spans are 0-based and end-exclusive. The explicit unit is never inferred. */
/** The window a tool's arguments ask of its value: the lines, and the name the value answers to (a path), so a receipt
 * in a batch names the argument it answers in its own value (financial-document-processor 2026-09-10: ten read_file
 * receipts of {address, content}, the path only in the call list, a count of ten slipped and a memo was filed with
 * another file's amounts). A window from line 1 without an end is the whole value's, shown as a whole value is. */
export type Window = Readonly<{ kind: "lines" | "bytes"; start: number; end?: number; name?: string; continuation: (next: number, span: number) => string }>

export interface Tool {
  readonly definition: ToolDefinition
  /** The connection this tool came with: it is offered where connections are made and retires with the connection. */
  readonly connection?: string
  /** A tool that makes connections: where it is offered, the tools of the standing connections are offered too. */
  readonly connects?: true
  execute(memory: Memory, invocation: ToolInvocation, signal?: AbortSignal): Promise<Address>
  /** The window the given arguments ask for; absent when the whole value was requested. */
  window?(args: Json | undefined, resultBytes: number): Window | undefined
}

type ToolBinding = Readonly<{
  address: Address
  definition: ToolDefinition
  connection?: string
  connects?: true
  execute: Tool["execute"]
  window?: Tool["window"]
}>

const bindTool = (memory: Memory, tool: Tool): ToolBinding => {
  const definition = toolDefinition({
    description: tool.definition.description,
    name: tool.definition.name,
    parameters: tool.definition.parameters,
  }, "tool definition")
  if (definition.name === CALL_NAME) throw new Error(`${definition.name} is a processor projection`)
  return Object.freeze({
    address: toolDefinitionAddress(memory, definition),
    definition,
    ...(tool.connection === undefined ? {} : { connection: tool.connection }),
    ...(tool.connects === true ? { connects: true as const } : {}),
    execute: tool.execute.bind(tool),
    ...(tool.window === undefined ? {} : { window: tool.window.bind(tool) }),
  })
}

/** The machine's tools, bound once, and the tools its standing connections bring, bound as they stand: a connected tool
 * is a binding like any other, addressed by its definition, and is gone when its connection is; a connected name that
 * collides with a standing one stays unbound, first come first bound, and the connection's receipt names it. */
export class ToolSet {
  readonly #memory: Memory
  readonly #standing: readonly ToolBinding[]
  readonly #connected: () => readonly Tool[]
  readonly #bound = new WeakMap<Tool, ToolBinding>()
  readonly #launch: ((invocation: ToolInvocation, target: Address, argument: Address) => Promise<Address>) | undefined
  readonly #sessions = new Map<string, ToolBinding>()
  /** Descriptors read once and found to be no session: the index asks at every replayed call, the record is not reread. */
  readonly #plain = new Set<string>()

  constructor(memory: Memory, tools: readonly Tool[], connected: () => readonly Tool[] = () => [], launch?: (invocation: ToolInvocation, target: Address, argument: Address) => Promise<Address>) {
    this.#memory = memory
    this.#connected = connected
    this.#launch = launch
    const names = new Set<string>()
    this.#standing = Object.freeze(tools.map((tool): ToolBinding => {
      if (tool.connection !== undefined) throw new Error(`${tool.definition.name} is a connected tool; connected tools stand through the connections, not the machine's own list`)
      const binding = bindTool(memory, tool)
      if (names.has(binding.definition.name)) throw new Error(`duplicate tool name: ${binding.definition.name}`)
      names.add(binding.definition.name)
      return binding
    }))
  }

  get bindings(): readonly ToolBinding[] {
    const names = new Set(this.#standing.map((binding) => binding.definition.name))
    const bindings = [...this.#standing]
    for (const tool of this.#connected()) {
      if (names.has(tool.definition.name)) continue
      let binding = this.#bound.get(tool)
      if (binding === undefined) { binding = bindTool(this.#memory, tool); this.#bound.set(tool, binding) }
      names.add(binding.definition.name)
      bindings.push(binding)
    }
    return bindings
  }

  named(name: string): ToolBinding | undefined {
    return this.bindings.find((binding) => binding.definition.name === name)
  }

  addressed(address: Address): ToolBinding | undefined {
    return this.bindings.find((binding) => binding.address.equals(address)) ?? this.#session(address)
  }

  /** A program that declares itself a session is bound as a tool whose execution is its launch: invoked by any verb,
   * it runs as a session of its own and the receipt names it; the machine lends the launch. */
  #session(address: Address): ToolBinding | undefined {
    const launch = this.#launch
    if (launch === undefined) return undefined
    const key = address.toString()
    const held = this.#sessions.get(key)
    if (held !== undefined) return held
    if (this.#plain.has(key)) return undefined
    const descriptor = contextDescriptorAt(this.#memory, address)
    if (descriptor === undefined || descriptor.session !== true) { this.#plain.add(key); return undefined }
    const binding: ToolBinding = Object.freeze({ address, definition: { name: descriptor.name, description: descriptor.description, parameters: descriptor.parameters },
      execute: (_memory: Memory, invocation: ToolInvocation) => launch(invocation, address, invocation.argument) })
    this.#sessions.set(key, binding)
    return binding
  }
}

/** A text parameter takes the address of a text Block in place of the text, for every tool at this one point: the
 * record keeps the address the model wrote and the tool receives the Block's text, so a line, a stdin, a file's text
 * or an edit's new text never need retyping (2026-09-10: 28 to 32 percent of bash lines with long literals carried
 * a copy by hand of an earlier receipt's bytes). The schema decides, at any depth: a string the schema types as a
 * reference (from, replace, tool, a build source) is the address itself and stands; a string the schema types as
 * text that is exactly a reference the argument carries as an edge is read through; a value the schema leaves
 * untyped (store's value: any JSON, whose references derive edges) is data as written. A Block that is not text is
 * refused with the road. */
const readThrough = (memory: Memory, argument: Block, name: string, schema: Json | undefined, value: Json, path: string): Json => {
  if (!isJsonObject(schema) || Object.keys(schema).length === 0) return value
  if (typeof value === "string") {
    if (schema["type"] !== "string" || schema["pattern"] === REFERENCE_PATTERN || !/^sha256:[0-9a-f]{64}$/.test(value)) return value
    const address = parseReference(value, `${name}${path}`)
    if (!argument.edges.some((edge) => edge.equals(address))) return value
    const block = memory.get(address)
    if (block === undefined) return value
    try { return decodeUtf8(block.data()) } catch { throw new Error(`${name}${path} names ${value}, a Block that is not text (${block.data().length} bytes): a text parameter takes text or the address of a text Block; bytes go to the computer with write_file {path, from}`) }
  }
  if (Array.isArray(value)) return value.map((item, at) => readThrough(memory, argument, name, schema["items"], item, `${path}[${at}]`))
  if (isJsonObject(value)) {
    const properties = schema["properties"]
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, readThrough(memory, argument, name, isJsonObject(properties) && key in properties ? properties[key] : isJsonObject(schema["additionalProperties"]) ? schema["additionalProperties"] : undefined, item, `${path}.${key}`)]))
  }
  return value
}

export const argumentObject = (memory: Memory, address: Address, definition: ToolDefinition): Readonly<Record<string, Json>> => {
  const name = definition.name
  const block = memory.get(address)
  if (block === undefined) throw new Error(`${name} argument does not stand: ${address}`)
  let value: Json
  try { value = decodeJson(block.data()) } catch {
    // The refusal names the cause: a Block of text handed as the argument itself is not the object of parameters
    const head = decodeUtf8(block.data().slice(0, 40), false)
    throw new Error(`${name} argument must be a JSON object of its parameters, and this argument Block is not canonical JSON (${block.data().length} bytes beginning ${JSON.stringify(head)}); to hand a Block's content to a tool, name its sha256: reference in the field that takes one`)
  }
  if (!isJsonObject(value)) throw new Error(`${name} argument must be a JSON object of its parameters, and this argument is ${Array.isArray(value) ? "an array" : `a ${typeof value === "object" ? "null" : typeof value}`}; pass the parameters as an object. Parameter schema: ${jsonText(definition.parameters)}. Use the named tool when offered; otherwise load its descriptor to restore its tools. Raw call.argument must still match this parameter schema.`)
  return readThrough(memory, block, name, definition.parameters, value, "") as Readonly<Record<string, Json>>
}

/** A reader is total where the intent is single: an argument of one key the tool does not take, whose value is an
 * object of the tool's own fields, is that object, the model's markup around it leaked (circuit-fibsqrt 2026-09-10:
 * {"invoke name=\"write_file\"": {path, text}} refused with a field list and no address for its 46 kB text, 190 s). */
export const singleIntent = (args: Readonly<Record<string, Json>>, definition: ToolDefinition): Readonly<Record<string, Json>> => {
  const keys = Object.keys(args)
  if (keys.length !== 1) return args
  const properties = definition.parameters["properties"]
  if (!isJsonObject(properties) || keys[0]! in properties) return args
  const inner = args[keys[0]!]
  if (!isJsonObject(inner)) return args
  const required = Array.isArray(definition.parameters["required"]) ? definition.parameters["required"].filter((name): name is string => typeof name === "string") : []
  const innerKeys = Object.keys(inner)
  return innerKeys.length > 0 && innerKeys.every((key) => key in properties) && required.every((key) => key in inner) ? inner : args
}

/** The tools each argument name belongs to, from their definitions: the road a refusal of an unknown argument names. */
export type ArgumentOwners = ReadonlyMap<string, readonly string[]>
export const argumentOwners = (definitions: readonly ToolDefinition[]): ArgumentOwners => {
  const owners = new Map<string, string[]>()
  for (const definition of definitions) {
    const properties = definition.parameters["properties"]
    if (!isJsonObject(properties)) continue
    for (const field of Object.keys(properties)) owners.set(field, [...(owners.get(field) ?? []), definition.name])
  }
  return owners
}

/** The refusal names the tool refusing and, for an argument another tool takes, that tool: a field list alone read
 * as another tool's (install-windows-3.11 2026-09-10: bash refused until and waitMs with the field list, the model
 * read the list as spawn's and concluded spawn was gone). */
export const exactArguments = (value: Readonly<Record<string, Json>>, required: readonly string[], optional: readonly string[] = [], name?: string, owners?: ArgumentOwners): void => {
  const admitted = new Set([...required, ...optional])
  const received = Object.keys(value)
  const belongs = (field: string): string => {
    const elsewhere = (owners?.get(field) ?? []).filter(owner => owner !== name)
    return elsewhere.length === 0 ? "" : ` (${field} is an argument of ${elsewhere.join(" and ")})`
  }
  const errors = [
    ...required.filter(field => value[field] === undefined).map(field => `missing argument: ${field}`),
    ...received.filter(field => !admitted.has(field)).map(field => `unknown argument: ${field}${belongs(field)}`),
  ]
  if (errors.length > 0) throw new Error(`${name === undefined ? "" : `${name} refused: `}${errors.join("; ")}. Required fields: ${jsonText(required)}. Optional fields: ${jsonText(optional)}. Received fields: ${jsonText(received)}.`)
}
/** Returned independent invocations and their atomic delivery receipts. */
export const RETURN_VIA = "runtime:return"
export const RETURN_RECEIPT_VIA = "runtime:returns"
