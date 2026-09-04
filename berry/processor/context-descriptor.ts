import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeJson, encodeJson, isJsonObject, jsonObject } from "./json.ts"
import type { ToolDefinition } from "./model.ts"
import { decodeText } from "./text.ts"

export const TOOL_NAME_PATTERN = "^[A-Za-z0-9_-]{1,64}$"
const TOOL_NAME = new RegExp(TOOL_NAME_PATTERN)
const INDEX_BYTES = 4
const HEADER_BYTES = INDEX_BYTES * 2

export type ContextDescriptor = ToolDefinition & Readonly<{
  executor: Address
  entry: Address
  tools: readonly Address[]
}>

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

export const toolDefinitionData = (definition: ToolDefinition): Uint8Array => {
  const value = toolDefinition({ description: definition.description, name: definition.name, parameters: definition.parameters }, "tool definition")
  return encodeJson(value)
}

export const contextDescriptorData = (definition: ToolDefinition, executor: number, entry: number): Uint8Array => {
  if (!Number.isSafeInteger(executor) || executor < 0 || executor > 0xffffffff) throw new Error(`${definition.name}: context descriptor executor is not a u32`)
  if (!Number.isSafeInteger(entry) || entry < 0 || entry > 0xffffffff) throw new Error(`${definition.name}: context descriptor entry is not a u32`)
  const encoded = toolDefinitionData(definition)
  const data = new Uint8Array(HEADER_BYTES + encoded.length)
  const view = new DataView(data.buffer)
  view.setUint32(0, executor)
  view.setUint32(INDEX_BYTES, entry)
  data.set(encoded, HEADER_BYTES)
  return data
}

/** Decode an ordinary Block under the ContextDescriptor role selected by Processor state. */
export const readContextDescriptor = (memory: Memory, address: Address): ContextDescriptor => {
  const block = memory.get(address)
  if (block === undefined) throw new Error(`context descriptor does not stand: ${address}`)
  const data = block.data()
  if (data.length < HEADER_BYTES) throw new Error(`context descriptor data is truncated: ${address}`)
  const view = new DataView(data.buffer, data.byteOffset, HEADER_BYTES)
  const executorIndex = view.getUint32(0)
  const entryIndex = view.getUint32(INDEX_BYTES)
  const definition = toolDefinition(decodeJson(data.slice(HEADER_BYTES)), `context descriptor ${address}`)
  const executor = block.edges[executorIndex]
  if (executor === undefined) throw new Error(`context descriptor executor names no edge: ${address}`)
  if (memory.get(executor) === undefined) throw new Error(`context descriptor executor does not stand: ${executor}`)
  const entry = block.edges[entryIndex]
  if (entry === undefined) throw new Error(`context descriptor entry names no edge: ${address}`)
  const text = memory.get(entry)
  if (text === undefined) throw new Error(`context descriptor entry does not stand: ${entry}`)
  decodeText(text)
  return Object.freeze({
    ...definition,
    executor,
    entry,
    tools: Object.freeze(block.edges.filter((_, index) => index !== executorIndex && index !== entryIndex)),
  })
}
