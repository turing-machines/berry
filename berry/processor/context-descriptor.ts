import { decodeJson, encodeJson, isJsonObject, jsonObject } from "../utils/json.ts"
import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { classifierQuestions, routineModel, type ClassifierQuestions, type RoutineModel, type ToolDefinition } from "../model.ts"
import { decodeText } from "./text.ts"
import { schemaDefinition } from "../utils/schema.ts"
import type { Json } from "../utils/json.ts"
import { continuationDefinition, continuationCalls, type Continuation } from "./continuation.ts"
import { parseReference } from "./references.ts"

export const TOOL_NAME_PATTERN = "^[A-Za-z0-9_-]{1,64}$"
const TOOL_NAME = new RegExp(TOOL_NAME_PATTERN)
const INDEX_BYTES = 4

/** The tool list is the surface: the descriptor's edges beside its system are the tools a frame of it may call,
 * routines (descriptors, text) and the world's tools (definitions, code) alike, each by the address of its
 * definition; the record's own load, store, history, diff, referrers and call come to every frame. Retained descriptor reads may add direct bindings. Which
 * kind an edge is decides who binds it: a descriptor opens a child frame, a definition the ToolSet holds runs code. */
export type ContextDescriptor = ToolDefinition & Readonly<{
  system: Address
  tools: readonly Address[]
}> & ContextPolicy

/** How a routine runs when invoked: `session` says it is a session of its own, launched however it is invoked, a
 * call on it being a launch whose receipt names the session, since the routine's nature is the routine's to declare
 * and not the caller's verb to get right (MiniMax 2026-09-18: told to launch the task, it called it). `model` says
 * which class of model its frames run on and by which role the catalog binds the row, generation by its own name
 * when the block is absent, the language's own law; a routine of the classifier class carries `questions`, the ones
 * its frame asks over its argument as the state. Tool calling is a model capability;
 * declarative calls belong to the Processor regardless of that capability. */
export type ContextPolicy = Readonly<{ effects?: "memory"; wait?: true; returns?: Json; session?: true; model?: RoutineModel; questions?: ClassifierQuestions; on_stop?: Continuation }>

/** The class a routine runs on, generation when it says nothing. */
export const routineClass = (policy: Pick<ContextPolicy, "model">): RoutineModel["class"] => policy.model?.class ?? "generation"

export const contextPolicy = (value: Readonly<Record<string, unknown>>): ContextPolicy => {
  if (value.effects !== undefined && value.effects !== "memory") throw new Error("effects must be memory")
  if (value.wait !== undefined && value.wait !== true) throw new Error("wait must be true when specified")
  if (value.returns !== undefined) schemaDefinition(value.returns as Json, "returns")
  if (value.session !== undefined && value.session !== true) throw new Error("session must be true when specified")
  const model = value.model === undefined ? undefined : routineModel(value.model)
  const questions = value.questions === undefined ? undefined : classifierQuestions(value.questions)
  const on_stop = value.on_stop === undefined ? undefined : continuationDefinition(value.on_stop)
  const cls = model?.class ?? "generation"
  if (cls === "classifier" && questions === undefined) throw new Error("a routine of the classifier class asks questions: name them under questions")
  if (cls !== "classifier" && questions !== undefined) throw new Error("a routine with questions is of the classifier class: say model: {class: classifier}")
  return { ...(on_stop === undefined ? {} : { on_stop }), ...(value.session === true ? { session: true as const } : {}), ...(value.effects === undefined ? {} : { effects: "memory" as const }), ...(value.wait === true ? { wait: true as const } : {}), ...(value.returns === undefined ? {} : { returns: value.returns as Json }), ...(model === undefined ? {} : { model }), ...(questions === undefined ? {} : { questions }) }
}

export const contextDefinitionData = (definition: ToolDefinition & ContextPolicy, continuationReference?: string): Uint8Array => {
  const { on_stop, ...policy } = contextPolicy(definition)
  if (on_stop !== undefined && continuationReference === undefined) throw new Error("a continuation descriptor requires its linked reference")
  return encodeJson({ ...toolDefinition({ name: definition.name, description: definition.description, parameters: definition.parameters }, "context definition"), ...policy, ...(on_stop === undefined ? {} : { on_stop: continuationReference! }) })
}

export const toolDefinition = (value: unknown, subject: string): ToolDefinition => {
  const object = jsonObject(value, subject)
  const keys = Object.keys(object)
  if (keys.length !== 3 || !keys.includes("description") || !keys.includes("name") || !keys.includes("parameters")) throw new Error(`${subject} is invalid`)
  const name = object["name"]
  const description = object["description"]
  const parameters = object["parameters"]
  if (typeof name !== "string" || !TOOL_NAME.test(name)) throw new Error(`${subject} name is invalid`)
  if (typeof description !== "string" || description.trim() === "") throw new Error(`${subject} description is invalid`)
  if (!isJsonObject(parameters) || parameters["type"] !== "object") throw new Error(`${subject} parameters are invalid`)
  const snapshot = decodeJson(encodeJson(parameters))
  if (!isJsonObject(snapshot)) throw new Error(`${subject} parameters are invalid`)
  return Object.freeze({ name, description, parameters: snapshot })
}

export const toolDefinitionData = (definition: ToolDefinition): Uint8Array =>
  encodeJson(toolDefinition({ description: definition.description, name: definition.name, parameters: definition.parameters }, "tool definition"))

/** A tool's address is its definition's: the one Block the ToolSet binds, the seed compiler links and a descriptor
 * names as an edge, the same bytes wherever it is appended. */
export const toolDefinitionAddress = (memory: Memory, definition: ToolDefinition): Address => memory.append(toolDefinitionData(definition), [])

export const contextDescriptorData = (definition: ToolDefinition & ContextPolicy, system: number, continuationReference?: string): Uint8Array => {
  if (!Number.isSafeInteger(system) || system < 0 || system > 0xffffffff) throw new Error(`${definition.name}: context descriptor system is not a u32`)
  const encoded = contextDefinitionData(definition, continuationReference)
  const data = new Uint8Array(INDEX_BYTES + encoded.length)
  const view = new DataView(data.buffer)
  view.setUint32(0, system)
  data.set(encoded, INDEX_BYTES)
  return data
}

/** Optional interpretation; storage faults must not become a failed role match. */
export const contextDescriptorAt = (memory: Pick<Memory, "get">, address: Address): ContextDescriptor | undefined => {
  const block = memory.get(address)
  if (block === undefined || block.edges.length === 0) return undefined
  const data = block.data()
  if (data.length < INDEX_BYTES) return undefined
  const view = new DataView(data.buffer, data.byteOffset, INDEX_BYTES)
  const systemIndex = view.getUint32(0)
  const system = block.edges[systemIndex]
  if (system === undefined) return undefined
  let definition: ToolDefinition
  let policy: ContextPolicy
  let continuationAddress: Address | undefined
  // Read dependency bytes outside the format catch: storage corruption is never a failed descriptor match.
  let raw: Readonly<Record<string, Json>>
  try { raw = jsonObject(decodeJson(data.slice(INDEX_BYTES)), "context descriptor") } catch { return undefined }
  if (raw["on_stop"] !== undefined) {
    try { continuationAddress = parseReference(raw["on_stop"], "on_stop") } catch { return undefined }
    if (!block.edges.some(edge => edge.equals(continuationAddress!))) return undefined
  }
  const continuationBlock = continuationAddress === undefined ? undefined : memory.get(continuationAddress)
  if (continuationAddress !== undefined && continuationBlock === undefined) throw new Error(`context descriptor continuation does not stand: ${continuationAddress}`)
  try {
    const { effects, wait, returns, session, model, questions, on_stop: _, ...tool } = raw
    definition = toolDefinition(tool, `context descriptor ${address}`)
    policy = contextPolicy({ effects, wait, returns, session, model, questions, ...(continuationBlock === undefined ? {} : { on_stop: decodeJson(continuationBlock.data()) }) })
    for (const node of continuationCalls(policy.on_stop)) {
      const target = parseReference(node.call, "continuation call")
      if (!continuationBlock!.edges.some(edge => edge.equals(target))) throw new Error("continuation call has no bound edge")
    }
    schemaDefinition(definition.parameters, "parameters")
  } catch { return undefined }
  const text = memory.get(system)
  if (text === undefined) throw new Error(`context descriptor system does not stand: ${system}`)
  try { decodeText(text) } catch { return undefined }
  return Object.freeze({
    ...definition,
    ...policy,
    system,
    tools: Object.freeze(block.edges.filter((edge, index) => index !== systemIndex && (continuationAddress === undefined || !edge.equals(continuationAddress)))),
  })
}

/** The routines among a descriptor's tools: the edges that are descriptors themselves, each opening a child frame. */
export const routinesOf = (memory: Memory, descriptor: ContextDescriptor): readonly Address[] =>
  descriptor.tools.filter((address) => contextDescriptorAt(memory, address) !== undefined)

/** Execution requires the same interpretation used to project available targets. */
export const readContextDescriptor = (memory: Pick<Memory, "get">, address: Address): ContextDescriptor => {
  const descriptor = contextDescriptorAt(memory, address)
  if (descriptor === undefined) throw new Error(`invalid context descriptor: ${address}`)
  return descriptor
}

/** The name of a tool by the address the record holds for it: a descriptor's, or a definition's, since a connected
 * tool's address is its definition Block and the record keeps it after the connection is gone. A result that lands
 * after its connection ended is named from the record, never refused (WebArena 2026-09-16: a 52 s call outlived the
 * client's bound, the connection ended with it, and the result's transition faulted the machine on a name it held). */
export const toolNameAt = (memory: Pick<Memory, "get">, address: Address): string => {
  const name = contextDescriptorAt(memory, address)?.name ?? toolDefinitionAt(memory, address)?.name
  if (name === undefined) throw new Error(`invalid context descriptor: ${address}`)
  return name
}

/** The definition a tool's address holds, when the Block is one: what the record keeps of a connected tool after its
 * connection is gone, so its calls stay spelled by name in the window. */
export const toolDefinitionAt = (memory: Pick<Memory, "get">, address: Address): ToolDefinition | undefined => {
  const block = memory.get(address)
  if (block === undefined || block.edges.length > 0) return undefined
  try { return toolDefinition(decodeJson(block.data()), "tool definition") } catch { return undefined }
}
