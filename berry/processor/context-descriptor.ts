import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeJson, encodeJson, isJsonObject } from "./json.ts"
import type { ToolDefinition } from "./model.ts"
import { decodeText } from "./text.ts"

export const CONTEXT_DESCRIPTOR_NAME_PATTERN = "^[A-Za-z0-9_-]{1,64}$"
const CONTEXT_DESCRIPTOR_NAME = new RegExp(CONTEXT_DESCRIPTOR_NAME_PATTERN)
const SYSTEM_BYTES = 4

export type ContextDescriptor = ToolDefinition & Readonly<{
  system: Address
  tools: readonly Address[]
}>

export const toolDefinitionData = (definition: ToolDefinition): Uint8Array => {
  if (!CONTEXT_DESCRIPTOR_NAME.test(definition.name)) throw new Error(`invalid context descriptor name: ${definition.name}`)
  if (definition.description.trim() === "") throw new Error(`${definition.name}: context descriptor description is empty`)
  if (!isJsonObject(definition.parameters) || definition.parameters["type"] !== "object") throw new Error(`${definition.name}: context descriptor parameters are not an object JSON Schema`)
  return encodeJson({ description: definition.description, name: definition.name, parameters: definition.parameters })
}

export const contextDescriptorData = (definition: ToolDefinition, system: number): Uint8Array => {
  if (!Number.isSafeInteger(system) || system < 0 || system > 0xffffffff) throw new Error(`${definition.name}: context descriptor system is not a u32`)
  const encoded = toolDefinitionData(definition)
  const data = new Uint8Array(SYSTEM_BYTES + encoded.length)
  new DataView(data.buffer).setUint32(0, system)
  data.set(encoded, SYSTEM_BYTES)
  return data
}

/** Decode an ordinary Block under the ContextDescriptor role selected by Processor state. */
export const readContextDescriptor = (memory: Memory, address: Address): ContextDescriptor => {
  const block = memory.get(address)
  if (block === undefined) throw new Error(`context descriptor does not stand: ${address}`)
  const data = block.data()
  if (data.length < SYSTEM_BYTES) throw new Error(`context descriptor data is truncated: ${address}`)
  const systemIndex = new DataView(data.buffer, data.byteOffset, SYSTEM_BYTES).getUint32(0)
  const value = decodeJson(data.slice(SYSTEM_BYTES))
  if (!isJsonObject(value)) throw new Error(`context descriptor is not a JSON object: ${address}`)
  const keys = Object.keys(value)
  if (keys.length !== 3 || !keys.includes("description") || !keys.includes("name") || !keys.includes("parameters")) {
    throw new Error(`context descriptor tool definition is invalid: ${address}`)
  }
  const name = value["name"]
  const description = value["description"]
  const parameters = value["parameters"]
  if (typeof name !== "string" || !CONTEXT_DESCRIPTOR_NAME.test(name)) throw new Error(`context descriptor name is invalid: ${address}`)
  if (typeof description !== "string" || description.trim() === "") throw new Error(`context descriptor description is invalid: ${address}`)
  if (!isJsonObject(parameters) || parameters["type"] !== "object") throw new Error(`context descriptor parameters are invalid: ${address}`)
  const system = block.edges[systemIndex]
  if (system === undefined) throw new Error(`context descriptor system names no edge: ${address}`)
  const text = memory.get(system)
  if (text === undefined) throw new Error(`context descriptor system does not stand: ${system}`)
  decodeText(text)
  return Object.freeze({
    name,
    description,
    parameters,
    system,
    tools: Object.freeze(block.edges.filter((_, index) => index !== systemIndex)),
  })
}
