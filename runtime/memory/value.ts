import {utf8Length} from '../../utils/utf8.ts'

export type Value = null | boolean | number | string | readonly Value[] | {readonly [key: string]: Value}

// Raw data in one tool page. Encoded values and their enclosing messages
// have independent host limits and may contain more than one page.
export const valuePageBytes = 1 << 20

export function jsonBytes(value: Value): number {
  return Buffer.byteLength(JSON.stringify(value))
}

const empty = {array: Object.freeze([]), object: Object.freeze({})}

// Content addresses use lexical key order, including numeric-looking keys that
// JSON.stringify would otherwise reorder. Input must already be captured data.
export function encode(value: Value): string {
  return canonical(value, false)
}

export function canonical(value: Value, ordered: boolean): string {
  if (value === null || typeof value !== 'object' || ordered && !('toJSON' in Object.prototype) && !('toJSON' in Array.prototype))
    return JSON.stringify(value)
  if (Array.isArray(value)) return '[' + value.map(encode).join(',') + ']'
  let text = '{'
  for (const key of Object.keys(value).sort()) {
    if (text.length > 1) text += ','
    text += JSON.stringify(key) + ':' + encode((value as Record<string, Value>)[key]!)
  }
  return text + '}'
}

// Crossing an execution boundary captures plain data. Caller-owned objects and
// accessors never become mutable aliases into an accepted execution.
export function capture(input: unknown, byteLimit: number): Value {
  return captureWithSize(input, byteLimit).value
}

// The same traversal that accepts the data charges every byte of its canonical
// JSON. A caller budgeting a value can use that charge without addressing it.
export function captureWithSize(input: unknown, byteLimit: number): Readonly<ReturnType<typeof copyWithSize>> {
  return copyWithSize(input, byteLimit, empty)
}

export function captureEncoded(input: unknown, byteLimit: number) {
  return copyWithSize(input, byteLimit, empty, canonical)
}

export function valueByteLimit(limit: number): number {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid value byte limit')
  return limit
}

export class ValueBytesExceeded extends RangeError {
  // Capture may stop before the end of the value. This is a lower bound.
  readonly excess: number

  constructor(bytes: number, limit: number) {
    super(`Value exceeds byte limit of ${limit} bytes of encoded JSON. Reduce the value or pass large content by reference.`)
    this.excess = bytes - limit
  }
}

export function checkValueBytes(bytes: number, byteLimit: number): void {
  if (bytes > byteLimit) throw new ValueBytesExceeded(bytes, byteLimit)
}

type SizedValue = {value: Value; bytes: number; ordered: boolean}

// Edits and immediate serialization need an isolated tree. Retained values
// also freeze every container. The native Node bridge embeds this traversal.
export function copyWithSize(input: unknown, byteLimit: number, immutable: typeof empty, serialize: typeof canonical): SizedValue & {text: string}
export function copyWithSize(input: unknown, byteLimit: number, immutable?: typeof empty): SizedValue
export function copyWithSize(input: unknown, byteLimit: number, immutable?: typeof empty, serialize?: typeof canonical) {
  const limit = valueByteLimit(byteLimit)
  let bytes = 0
  let ordered = true
  // A UTF-16 unit needs at most six JSON bytes (a \uXXXX escape).
  // With room to spare, the final serialization can supply the exact size.
  // At the first uncertain limit, settle the prefix once and charge exactly
  // from there. Only captured strings are revisited, never caller properties.
  let pending = serialize ? [] as string[] : undefined
  const maximumStringBytes = (value: string) => 6 * value.length + 2
  const settle = (): void => {
    if (!pending) return
    for (const text of pending) bytes += utf8Length(text, 'json-string') - maximumStringBytes(text)
    pending = undefined
  }
  const ancestors: object[] = []
  const charge = (size: number): void => {
    bytes += size
    if (bytes <= limit) return
    settle()
    checkValueBytes(bytes, limit)
  }
  const stringSize = (value: string): number => {
    if (pending) {
      const maximum = maximumStringBytes(value)
      if (bytes + maximum <= limit) {
        pending.push(value)
        return maximum
      }
      settle()
    }
    checkValueBytes(bytes + value.length, limit)
    return utf8Length(value, 'json-string')
  }
  const visit = (value: unknown, depth: number): Value => {
    if (depth > 64) throw new Error('Value exceeds nesting limit of 64 levels. Flatten the nested objects or arrays.')
    if (value === null || typeof value === 'boolean') {
      charge(String(value).length)
      return value
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      charge(JSON.stringify(value).length)
      return value === 0 ? 0 : value
    }
    if (typeof value === 'string') {
      charge(stringSize(value))
      return value
    }
    if (typeof value !== 'object' || value === null) throw new Error('Expected a JSON value')
    if (ancestors.includes(value)) throw new Error('Cyclic value')
    charge(2)
    const keys = Reflect.ownKeys(value)
    const array = Array.isArray(value)
    const length = array ? keys.length - 1 : keys.length
    if (array) {
      if (Object.getOwnPropertyDescriptor(value, 'length')!.value !== length) throw new Error('Expected a dense array without extra properties')
    } else {
      const prototype = Object.getPrototypeOf(value)
      if (prototype !== Object.prototype && prototype !== null) throw new Error('Expected a plain object')
    }
    // Immutable empty containers have no descendants or caller-owned state.
    if (immutable && !length) return array ? immutable.array : immutable.object
    ancestors.push(value)
    charge(Math.max(0, length - 1))
    let result: Value
    if (array) {
      const items: Value[] = []
      for (let index = 0; index < length; index++) {
        const field = Object.getOwnPropertyDescriptor(value, String(index))
        if (!field || !('value' in field)) throw new Error('Expected an array value')
        items.push(visit(field.value, depth + 1))
      }
      result = items
    } else {
      if (keys.some(key => typeof key !== 'string')) throw new Error('Expected string keys')
      const fields: Record<string, Value> = {}
      // Capture in ordinal order; encoding also orders numeric-looking keys.
      const names = keys as string[]
      for (let i = 1; i < names.length; i++) {
        if (names[i - 1]! > names[i]!) {
          names.sort()
          break
        }
      }
      for (const key of names) {
        // Native JSON can move array-index keys ahead of the captured lexical order.
        const first = key.charCodeAt(0)
        if (first >= 48 && first <= 57) ordered = false
        charge(stringSize(key) + 1)
        const field = Object.getOwnPropertyDescriptor(value, key)!
        if (!field.enumerable || !('value' in field)) throw new Error('Expected an enumerable data property')
        const child = visit(field.value, depth + 1)
        // An inherited setter (including "__proto__") must never receive input.
        if (key in fields) {
          const data = {__proto__: null, value: child, enumerable: true, writable: true, configurable: true}
          Object.defineProperty(fields, key, data)
        } else fields[key] = child
      }
      result = fields
    }
    ancestors.pop()
    return immutable ? Object.freeze(result) : result
  }
  const value = visit(input, 0)
  if (serialize) {
    const text = serialize(value, ordered)
    if (pending?.length) bytes = Buffer.byteLength(text)
    return {value, bytes, ordered, text}
  }
  return {value, bytes, ordered}
}
