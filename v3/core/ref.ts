import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import { fault } from "./fault.ts"
import { type BlockId, blockIdFromText } from "./codec.ts"
import { type RefName, type ToolName, refNameFrom, toolNameFrom } from "./names.ts"
import {
  type BlockAddress,
  type Read,
  type Reading,
  encodeBlockAddress,
  readBlockAddress,
} from "./address.ts"
import type { AdmittedToolCall, OkResult } from "./message.ts"

/**
 * Ref is the store-wide movable name (§5). Core owns this storage-native
 * transition contract (§13): the exact `ref` field of a validated `sys_ref`
 * result is the sole source of the applied name and target.
 */
export const SYS_REF: ToolName = toolNameFrom("sys_ref")

export type RefRecord = Readonly<{
  name: RefName
  block: BlockId | null
}>

export type RefState = Readonly<{
  name: RefName
  block: BlockId
  result: BlockId
}>

/** Decoded request: `at` undefined selects the same-Step assistant block;
 * `at` null clears the name (§10). */
export type RefInput = Readonly<{
  name: RefName
  at?: BlockAddress | null
}>

export const readRefInput = (input: JsonValue): Read<RefInput> => {
  if (!isJsonObject(input)) {
    throw fault("sys_ref_input_invalid", {
      expected: "{ name: RefName, at?: BlockAddress | null }",
      observed: typeof input,
    })
  }
  for (const key of Object.keys(input)) {
    if (key !== "name" && key !== "at") {
      throw fault("sys_ref_input_invalid", { expected: "only name and at fields", observed: key })
    }
  }
  const name = input["name"]
  if (typeof name !== "string") {
    throw fault("sys_ref_input_invalid", { field: "name", expected: "RefName", observed: typeof name })
  }
  const refName = refNameFrom(name)
  if (!("at" in input)) return { value: { name: refName }, readings: [] }
  if (input["at"] === null) return { value: { name: refName, at: null }, readings: [] }
  const at = readBlockAddress(input["at"] as JsonValue)
  return { value: { name: refName, at: at.value }, readings: at.readings }
}

export const decodeRefPostcondition = (value: JsonValue | undefined): RefRecord => {
  if (!isJsonObject(value)) {
    throw fault("ref_postcondition_invalid", { expected: "{ name, block | null }", observed: typeof value })
  }
  const keys = Object.keys(value).sort()
  if (keys.join(",") !== "block,name" || typeof value["name"] !== "string") {
    throw fault("ref_postcondition_invalid", { expected: "{ name: RefName, block: BlockId | null }", observed: keys })
  }
  const block = value["block"]
  if (block !== null && typeof block !== "string") {
    throw fault("ref_postcondition_invalid", { field: "block", expected: "BlockId | null", observed: typeof block })
  }
  return {
    name: refNameFrom(value["name"]),
    block: block === null ? null : blockIdFromText(block),
  }
}

export const encodeRefPostcondition = (record: RefRecord): JsonValue => ({
  name: record.name,
  block: record.block,
})

/**
 * Validate one applied call/result pair (§3 storage law 7): the result must
 * reference a `sys_ref` call, satisfy its exact contract, and its non-null
 * `ref.block` must equal the call's pinned `at` target.
 */
export const validateRefApplication = (call: AdmittedToolCall, result: OkResult): RefRecord => {
  if (call.tool !== SYS_REF) {
    throw fault("apply_ref_invalid", { expected: SYS_REF, observed: call.tool })
  }
  const extensionKeys = Object.keys(result.extension)
  if (extensionKeys.length !== 1 || extensionKeys[0] !== "ref") {
    throw fault("apply_ref_invalid", { expected: "exact ref field on success", observed: extensionKeys.sort() })
  }
  const record = decodeRefPostcondition(result.extension["ref"])
  const input = readRefInput(call.input).value
  if (input.name !== record.name) {
    throw fault("apply_ref_invalid", { expected: input.name, observed: record.name })
  }
  const pinned = call.targets["at"]
  if (record.block === null) {
    if (input.at !== null || pinned !== undefined) {
      throw fault("apply_ref_invalid", { expected: "clear only for at: null with no pin", observed: record })
    }
    return record
  }
  if (pinned === undefined || pinned !== record.block) {
    throw fault("apply_ref_invalid", {
      expected: pinned ?? "pinned at target",
      observed: record.block,
    })
  }
  return record
}

/** Rebuild or extend current Refs from an ordered application sequence (§3
 * storage law 6). A null record removes RefState but never a block. */
export const applyRefRecord = (
  current: Map<RefName, RefState>,
  record: RefRecord,
  result: BlockId,
): void => {
  if (record.block === null) {
    current.delete(record.name)
    return
  }
  current.set(record.name, { name: record.name, block: record.block, result })
}

export const describeRefReadings = (readings: readonly Reading[]): JsonValue =>
  readings.length === 0 ? null : (readings as unknown as JsonValue)

export const refInputToCanonical = (input: RefInput): JsonValue => {
  if (input.at === undefined) return { name: input.name }
  if (input.at === null) return { name: input.name, at: null }
  return { name: input.name, at: encodeBlockAddress(input.at) }
}
