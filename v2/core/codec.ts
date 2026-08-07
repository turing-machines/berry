import { createHash } from 'node:crypto'

import { fail, invariant } from './fault.ts'

export type Bytes = Uint8Array

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | Readonly<{ [key: string]: JsonValue }>

export type JsonObject = Readonly<{ [key: string]: JsonValue }>

export const CODEC_VERSION = 1
export const MAX_BLOCK_BYTES = 1024 * 1024

export function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

export function isJson(value: unknown): value is JsonValue {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isJson)
  return isRecord(value) && Object.values(value).every(isJson)
}

export function json(value: unknown): JsonValue {
  invariant(isJson(value), 'invalid_json')
  return freezeJson(cloneJson(value))
}

export function jsonObject(value: unknown): JsonObject {
  const checked = json(value)
  invariant(isRecord(checked), 'expected_json_object')
  return checked
}

export function canonicalJson(value: JsonValue): string {
  if (value === null) return 'null'
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (typeof value === 'number') {
    invariant(Number.isFinite(value), 'invalid_number')
    return Object.is(value, -0) ? '0' : String(value)
  }
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  const record = value as Readonly<{ [key: string]: JsonValue }>
  return `{${Object.keys(record)
    .sort(compareUtf8)
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key]!)}`)
    .join(',')}}`
}

export function canonicalBytes(value: JsonValue): Bytes {
  return new TextEncoder().encode(canonicalJson(value))
}

export function parseJson(text: string): JsonValue {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    fail('invalid_json_text')
  }
  return json(parsed)
}

export function digest(domain: string, bytes: Bytes): string {
  const hash = createHash('sha256')
  hash.update(new TextEncoder().encode(`${domain}\0${CODEC_VERSION}\0`))
  hash.update(bytes)
  return hash.digest('hex')
}

export function equalJson(left: JsonValue, right: JsonValue): boolean {
  return canonicalJson(left) === canonicalJson(right)
}

export function compareUtf8(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right))
}

export function copyBytes(bytes: Bytes): Bytes {
  return Uint8Array.from(bytes)
}

function cloneJson(value: JsonValue): JsonValue {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(cloneJson)
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneJson(item)]))
}

function freezeJson(value: JsonValue): JsonValue {
  if (value !== null && typeof value === 'object') {
    for (const item of Array.isArray(value) ? value : Object.values(value)) freezeJson(item)
    Object.freeze(value)
  }
  return value
}
