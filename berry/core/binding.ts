import type { JsonValue } from "./json.ts"
import { isJsonObject } from "./json.ts"
import { fault } from "./fault.ts"
import type { BindingKey } from "./names.ts"
import { bindingKeyFrom } from "./names.ts"
import type { BlockAddress } from "./address.ts"
import { decodeBlockAddress } from "./address.ts"

/**
 * The `binding` success field of a `sys_bind` result (§9.1, §9.3): `value:
 * null` clears (an `address` beside null is invalid); any other explicit
 * value sets; `address` sets an address; both may stand together. Strings
 * are never reparsed as JSON; `""` and `{}` are valid values. Core owns
 * this contract (§17.5); a field named `binding` on any other result is
 * inert (§9.2).
 */
export type BindingValue = Exclude<JsonValue, null>

export type BindingRecord = Readonly<{
  key: BindingKey
  value?: BindingValue | null
  address?: BlockAddress
}>

export const decodeBindingRecord = (value: JsonValue): BindingRecord => {
  if (!isJsonObject(value)) {
    throw fault("binding_record_invalid", { expected: "{ key, value?, address? }", observed: typeof value })
  }
  const keys = Object.keys(value).sort()
  const lawfulKeys = keys.every((k) => k === "address" || k === "key" || k === "value")
  const key = bindingKeyFrom(typeof value["key"] === "string" ? value["key"] : "")
  if (!lawfulKeys) {
    throw fault("binding_record_invalid", { expected: "keys within { key, value, address }", observed: keys })
  }
  const hasValue = "value" in value && value["value"] !== undefined
  const hasAddress = "address" in value && value["address"] !== undefined
  if (hasValue && value["value"] === null) {
    if (hasAddress) {
      throw fault("binding_record_invalid", { expected: "no address beside value: null", observed: keys })
    }
    return { key, value: null }
  }
  if (!hasValue && !hasAddress) {
    throw fault("binding_record_invalid", { expected: "a value, an address, or value: null", observed: keys })
  }
  const address = hasAddress ? decodeBlockAddress(value["address"] as JsonValue, "$.address") : undefined
  if (hasValue && hasAddress) return { key, value: value["value"] as BindingValue, address: address as BlockAddress }
  if (hasValue) return { key, value: value["value"] as BindingValue }
  return { key, address: address as BlockAddress }
}
