import type { Address } from "../memory/address.ts"
import type { Memory } from "../memory/memory.ts"
import { decodeJson, encodeJson, isJsonObject } from "./json.ts"
import type { ToolDefinition } from "./model.ts"
import { decodeText } from "./text.ts"

export const ROUTINE_NAME_PATTERN = "^[A-Za-z0-9_-]{1,64}$"
const ROUTINE_NAME = new RegExp(ROUTINE_NAME_PATTERN)
const SYSTEM_BYTES = 4

export type Routine = ToolDefinition & Readonly<{
  system: Address
  callees: readonly Address[]
}>

export const toolDefinitionData = (definition: ToolDefinition): Uint8Array => {
  if (!ROUTINE_NAME.test(definition.name)) throw new Error(`invalid routine name: ${definition.name}`)
  if (definition.description.trim() === "") throw new Error(`${definition.name}: routine description is empty`)
  if (!isJsonObject(definition.parameters) || definition.parameters["type"] !== "object") throw new Error(`${definition.name}: routine parameters are not an object JSON Schema`)
  return encodeJson({ description: definition.description, name: definition.name, parameters: definition.parameters })
}

export const routineData = (definition: ToolDefinition, system: number): Uint8Array => {
  if (!Number.isSafeInteger(system) || system < 0 || system > 0xffffffff) throw new Error(`${definition.name}: routine system is not a u32`)
  const encoded = toolDefinitionData(definition)
  const data = new Uint8Array(SYSTEM_BYTES + encoded.length)
  new DataView(data.buffer).setUint32(0, system)
  data.set(encoded, SYSTEM_BYTES)
  return data
}

/** Decode an ordinary Block under the Routine role selected by Processor state. */
export const readRoutine = (memory: Memory, address: Address): Routine => {
  const block = memory.get(address)
  if (block === undefined) throw new Error(`routine does not stand: ${address}`)
  const data = block.data()
  if (data.length < SYSTEM_BYTES) throw new Error(`routine data is truncated: ${address}`)
  const systemIndex = new DataView(data.buffer, data.byteOffset, SYSTEM_BYTES).getUint32(0)
  const value = decodeJson(data.slice(SYSTEM_BYTES))
  if (!isJsonObject(value)) throw new Error(`routine is not a JSON object: ${address}`)
  const keys = Object.keys(value)
  if (keys.length !== 3 || !keys.includes("description") || !keys.includes("name") || !keys.includes("parameters")) {
    throw new Error(`routine tool definition is invalid: ${address}`)
  }
  const name = value["name"]
  const description = value["description"]
  const parameters = value["parameters"]
  if (typeof name !== "string" || !ROUTINE_NAME.test(name)) throw new Error(`routine name is invalid: ${address}`)
  if (typeof description !== "string" || description.trim() === "") throw new Error(`routine description is invalid: ${address}`)
  if (!isJsonObject(parameters) || parameters["type"] !== "object") throw new Error(`routine parameters are invalid: ${address}`)
  const system = block.edges[systemIndex]
  if (system === undefined) throw new Error(`routine system names no edge: ${address}`)
  const text = memory.get(system)
  if (text === undefined) throw new Error(`routine system does not stand: ${system}`)
  decodeText(text)
  return Object.freeze({
    name,
    description,
    parameters,
    system,
    callees: Object.freeze(block.edges.filter((_, index) => index !== systemIndex)),
  })
}
