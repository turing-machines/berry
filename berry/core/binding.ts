import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import { fault } from "./fault.ts"
import type { BindingKey } from "./names.ts"
import { bindingKeyFrom } from "./names.ts"
import type { BlockAddress } from "./address.ts"
import { decodeBlockAddress } from "./address.ts"

/**
 * The `binding` success field of a `sys_bind` result (§9.1, §9.3): `value:
 * null` clears (an `at` beside null is invalid); any other explicit value
 * sets; `at` sets an address; both may stand together. Strings are never
 * reparsed as JSON; `""` and `{}` are valid values. Core owns this contract
 * (§17.5); a field named `binding` on any other result is inert (§9.2).
 */
export type BindingValue = Exclude<JsonValue, null>

export type BindingRecord = Readonly<{
  key: BindingKey
  value?: BindingValue | null
  at?: BlockAddress
}>

export const decodeBindingRecord = (value: JsonValue): BindingRecord => {
  if (!isJsonObject(value)) {
    throw fault("binding_record_invalid", { expected: "{ key, value?, at? }", observed: typeof value })
  }
  const keys = Object.keys(value).sort()
  const lawfulKeys = keys.every((k) => k === "at" || k === "key" || k === "value")
  const key = bindingKeyFrom(typeof value["key"] === "string" ? value["key"] : "")
  if (!lawfulKeys) {
    throw fault("binding_record_invalid", { expected: "keys within { key, value, at }", observed: keys })
  }
  const hasValue = "value" in value && value["value"] !== undefined
  const hasAt = "at" in value && value["at"] !== undefined
  if (hasValue && value["value"] === null) {
    if (hasAt) {
      throw fault("binding_record_invalid", { expected: "no at beside value: null", observed: keys })
    }
    return { key, value: null }
  }
  if (!hasValue && !hasAt) {
    throw fault("binding_record_invalid", { expected: "a value, an at, or value: null", observed: keys })
  }
  const at = hasAt ? decodeBlockAddress(value["at"] as JsonValue, "$.at") : undefined
  if (hasValue && hasAt) return { key, value: value["value"] as BindingValue, at: at as BlockAddress }
  if (hasValue) return { key, value: value["value"] as BindingValue }
  return { key, at: at as BlockAddress }
}
