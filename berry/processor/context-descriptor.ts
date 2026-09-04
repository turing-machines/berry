import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeJson, encodeJson, isJsonObject } from "./json.ts"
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

export const toolDefinitionData = (definition: ToolDefinition): Uint8Array => {
  if (!TOOL_NAME.test(definition.name)) throw new Error(`invalid tool name: ${definition.name}`)
  if (definition.description.trim() === "") throw new Error(`${definition.name}: tool description is empty`)
  if (!isJsonObject(definition.parameters) || definition.parameters["type"] !== "object") throw new Error(`${definition.name}: tool parameters are not an object JSON Schema`)
  return encodeJson({ description: definition.description, name: definition.name, parameters: definition.parameters })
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
  const value = decodeJson(data.slice(HEADER_BYTES))
  if (!isJsonObject(value)) throw new Error(`context descriptor is not a JSON object: ${address}`)
  const keys = Object.keys(value)
  if (keys.length !== 3 || !keys.includes("description") || !keys.includes("name") || !keys.includes("parameters")) {
    throw new Error(`context descriptor tool definition is invalid: ${address}`)
  }
  const name = value["name"]
  const description = value["description"]
  const parameters = value["parameters"]
  if (typeof name !== "string" || !TOOL_NAME.test(name)) throw new Error(`context descriptor name is invalid: ${address}`)
  if (typeof description !== "string" || description.trim() === "") throw new Error(`context descriptor description is invalid: ${address}`)
  if (!isJsonObject(parameters) || parameters["type"] !== "object") throw new Error(`context descriptor parameters are invalid: ${address}`)
  const executor = block.edges[executorIndex]
  if (executor === undefined) throw new Error(`context descriptor executor names no edge: ${address}`)
  if (memory.get(executor) === undefined) throw new Error(`context descriptor executor does not stand: ${executor}`)
  const entry = block.edges[entryIndex]
  if (entry === undefined) throw new Error(`context descriptor entry names no edge: ${address}`)
  const text = memory.get(entry)
  if (text === undefined) throw new Error(`context descriptor entry does not stand: ${entry}`)
  decodeText(text)
  return Object.freeze({
    name,
    description,
    parameters,
    executor,
    entry,
    tools: Object.freeze(block.edges.filter((_, index) => index !== executorIndex && index !== entryIndex)),
  })
}
