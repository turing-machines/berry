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

/** The record's fault code, minted only in this module and the write
 * door's shape check below — matchers import it. */
export const BINDING_RECORD_INVALID = "binding_record_invalid"

/** The §9.1 shape law, stated once: `value: null` clears alone (no
 * address beside it); otherwise a value, an address, or both. The fold's
 * reader below and the write door (machine admission) both run it, so
 * the two can never restate the law apart. */
export const checkBindingShape = (
  value: JsonValue | undefined,
  hasAddress: boolean,
  observed: readonly string[],
): void => {
  if (value === null && hasAddress) {
    throw fault(BINDING_RECORD_INVALID, { expected: "no address beside value: null", observed: [...observed] })
  }
  if (value === undefined && !hasAddress) {
    throw fault(BINDING_RECORD_INVALID, { expected: "a value, an address, or value: null", observed: [...observed] })
  }
}

export const decodeBindingRecord = (value: JsonValue): BindingRecord => {
  if (!isJsonObject(value)) {
    throw fault(BINDING_RECORD_INVALID, { expected: "{ key, value?, address? }", observed: typeof value })
  }
  const keys = Object.keys(value).sort()
  const lawfulKeys = keys.every((k) => k === "address" || k === "key" || k === "value")
  const key = bindingKeyFrom(typeof value["key"] === "string" ? value["key"] : "")
  if (!lawfulKeys) {
    throw fault(BINDING_RECORD_INVALID, { expected: "keys within { key, value, address }", observed: keys })
  }
  const hasValue = "value" in value && value["value"] !== undefined
  const hasAddress = "address" in value && value["address"] !== undefined
  checkBindingShape(hasValue ? (value["value"] as JsonValue) : undefined, hasAddress, keys)
  if (hasValue && value["value"] === null) return { key, value: null }
  const address = hasAddress ? decodeBlockAddress(value["address"] as JsonValue, "$.address") : undefined
  if (hasValue && hasAddress) return { key, value: value["value"] as BindingValue, address: address as BlockAddress }
  if (hasValue) return { key, value: value["value"] as BindingValue }
  return { key, address: address as BlockAddress }
}
