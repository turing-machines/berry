import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import { fault } from "./fault.ts"
import { type BindingKey, type ToolName, bindingKeyFrom, toolNameFrom } from "./names.ts"
import {
  type BlockAddress,
  type Read,
  type Reading,
  decodeBlockAddress,
  encodeBlockAddress,
  readBlockAddress,
} from "./address.ts"
import type { AdmittedToolCall, OkResult } from "./message.ts"

/**
 * Binding is trajectory-local derived state (§6). Core owns this second
 * storage-native transition contract (§13). `sys_bind` stores caller values
 * verbatim, starts no work and has no secret side channel.
 */
export const SYS_BIND: ToolName = toolNameFrom("sys_bind")

export type BindingValue = Exclude<JsonValue, null>

export type BindingRecord = Readonly<{
  key: BindingKey
  value?: BindingValue | null
  at?: BlockAddress
}>

/** Reserved key namespaces recognized by Machine projection (§6). All other
 * keys are inert stored state. */
export const WINDOW_AFTER: BindingKey = bindingKeyFrom("window/after")
export const LLM_CONFIG: BindingKey = bindingKeyFrom("llm/config")
export const PREFIX_NAMESPACE = "prefix/"
export const TOOLS_NAMESPACE = "tools/"

export const isPrefixKey = (key: BindingKey): boolean => key.startsWith(PREFIX_NAMESPACE)

export const isToolsKey = (key: BindingKey): boolean => {
  if (!key.startsWith(TOOLS_NAMESPACE)) return false
  const suffix = key.slice(TOOLS_NAMESPACE.length)
  return suffix.length > 0 && !suffix.includes("/")
}

/** Tool projection validates the `tools/*` suffix as ToolName through the one
 * canonical constructor (§9); declaration and dispatch share it. */
export const toolNameOfKey = (key: BindingKey): ToolName => toolNameFrom(key.slice(TOOLS_NAMESPACE.length))

const isReservedAddressKey = (key: BindingKey): boolean => isPrefixKey(key) || key === WINDOW_AFTER

const looksLikeAddress = (value: JsonValue): boolean => {
  if (typeof value === "string") return false
  if (!isJsonObject(value)) return false
  return "at" in value || "block" in value || "ref" in value
}

const BIND_SHAPE = "{ key: BindingKey, value?: JsonValue | null, at?: BlockAddress }"

/**
 * Total charitable reader for `sys_bind` input (§6, §13 Priors first).
 * Direct semantics: `value: null` clears (at beside null invalid); any other
 * explicit value sets the inline value; `at` sets an address; both may stand;
 * neither is invalid; strings are never reparsed as JSON. On `prefix/*` and
 * `window/after`, an address arriving inside `value` — optionally beside
 * descriptive prose — is lifted to the top-level `at`; the prose is not
 * stored. A `tools/*` descriptor carrying a `name` equal to its key-derived
 * ToolName is accepted with the copy dropped; a differing name is refused.
 */
export const readBindInput = (input: JsonValue): Read<BindingRecord> => {
  if (!isJsonObject(input)) {
    throw fault("sys_bind_input_invalid", { expected: BIND_SHAPE, observed: typeof input })
  }
  for (const field of Object.keys(input)) {
    if (field !== "key" && field !== "value" && field !== "at") {
      throw fault("sys_bind_input_invalid", { expected: "only key, value and at fields", observed: field })
    }
  }
  const rawKey = input["key"]
  if (typeof rawKey !== "string") {
    throw fault("sys_bind_input_invalid", { field: "key", expected: "BindingKey", observed: typeof rawKey })
  }
  const key = bindingKeyFrom(rawKey)
  const readings: Reading[] = []

  let value: JsonValue | undefined = "value" in input ? (input["value"] as JsonValue) : undefined
  let at: BlockAddress | undefined
  if ("at" in input) {
    const read = readBlockAddress(input["at"] as JsonValue)
    at = read.value
    readings.push(...read.readings)
  }

  if (value === null) {
    if (at !== undefined) {
      throw fault("sys_bind_input_invalid", {
        key,
        expected: "value: null clears the key and admits no at",
        mend: "clear with { key, value: null }, or set with value and/or at",
      })
    }
    return { value: { key, value: null }, readings }
  }

  // Enumerated charitable lift: reserved keys read a value-embedded address.
  if (value !== undefined && at === undefined && isReservedAddressKey(key) && looksLikeAddress(value)) {
    const container = value as Readonly<{ [k: string]: JsonValue }>
    const embedded = "at" in container ? container["at"] : container
    const read = readBlockAddress(embedded as JsonValue)
    at = read.value
    readings.push(...read.readings)
    readings.push(`lifted address inside value to at on reserved key ${key}; surrounding prose is not stored`)
    value = undefined
  }

  // tools/* descriptor: a name equal to the key-derived ToolName is a copy.
  if (isToolsKey(key) && isJsonObject(value)) {
    const descriptor = value as Readonly<{ [k: string]: JsonValue }>
    if (typeof descriptor["name"] === "string") {
      const derived = toolNameOfKey(key)
      if (descriptor["name"] === derived) {
        const { name: _dropped, ...rest } = descriptor
        value = rest as JsonValue
        readings.push(`dropped descriptor name equal to key-derived tool name ${derived}`)
      } else {
        throw fault("sys_bind_input_invalid", {
          key,
          expected: `descriptor without top-level name; the ToolName ${derived} derives from the key`,
          observed: descriptor["name"],
        })
      }
    }
  }

  if (value === undefined && at === undefined) {
    throw fault("sys_bind_input_invalid", {
      key,
      expected: "value and/or at",
      mend: "set an inline value, address a block with at, or clear with value: null",
    })
  }

  const record: BindingRecord = {
    key,
    ...(value !== undefined ? { value: value as BindingValue } : {}),
    ...(at !== undefined ? { at } : {}),
  }
  return { value: record, readings }
}

export const decodeBindingPostcondition = (value: JsonValue | undefined): BindingRecord => {
  if (!isJsonObject(value)) {
    throw fault("binding_postcondition_invalid", { expected: BIND_SHAPE, observed: typeof value })
  }
  const keys = Object.keys(value)
  for (const field of keys) {
    if (field !== "key" && field !== "value" && field !== "at") {
      throw fault("binding_postcondition_invalid", { expected: "only key, value and at fields", observed: field })
    }
  }
  if (typeof value["key"] !== "string") {
    throw fault("binding_postcondition_invalid", { field: "key", expected: "BindingKey", observed: typeof value["key"] })
  }
  const key = bindingKeyFrom(value["key"])
  const hasValue = "value" in value
  const hasAt = "at" in value
  if (hasValue && value["value"] === null && hasAt) {
    throw fault("binding_postcondition_invalid", { key, expected: "no at beside value: null" })
  }
  if (!hasValue && !hasAt) {
    throw fault("binding_postcondition_invalid", { key, expected: "value and/or at" })
  }
  return {
    key,
    ...(hasValue ? { value: value["value"] as BindingValue | null } : {}),
    ...(hasAt ? { at: decodeBlockAddress(value["at"] as JsonValue) } : {}),
  }
}

export const encodeBindingRecord = (record: BindingRecord): JsonValue => {
  const encoded: { [key: string]: JsonValue } = { key: record.key }
  if ("value" in record && record.value !== undefined) encoded["value"] = record.value
  if (record.value === null) encoded["value"] = null
  if (record.at !== undefined) encoded["at"] = encodeBlockAddress(record.at)
  return encoded
}

const sameAddress = (a: BlockAddress | undefined, b: BlockAddress | undefined): boolean => {
  if (a === undefined || b === undefined) return a === b
  if ("block" in a) return "block" in b && a.block === b.block
  return "ref" in b && a.ref === b.ref
}

/**
 * Validate one call/result pair for the fold (§6, law 5). Returns undefined
 * for records that merely wear the field name: they are inert, never faults.
 */
export const validateBindingResult = (call: AdmittedToolCall, result: OkResult): BindingRecord | undefined => {
  if (call.tool !== SYS_BIND) return undefined
  const extensionKeys = Object.keys(result.extension)
  if (extensionKeys.length !== 1 || extensionKeys[0] !== "binding") return undefined
  let record: BindingRecord
  let requested: BindingRecord
  try {
    record = decodeBindingPostcondition(result.extension["binding"])
    requested = readBindInput(call.input).value
  } catch {
    return undefined
  }
  if (record.key !== requested.key) return undefined
  // The stored record preserves the requested address; the historical pin
  // lives in ToolCall.targets.at (§6).
  if (record.at !== undefined) {
    if (!sameAddress(record.at, requested.at)) return undefined
    if ("block" in record.at && call.targets["at"] !== record.at.block) return undefined
    if ("ref" in record.at && call.targets["at"] === undefined) return undefined
  }
  return record
}
