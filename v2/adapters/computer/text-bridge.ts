import { isJson, json } from '../../core/codec.ts'
import type { ByteEvent, ProcessBridge, ProcessFrame } from '../../ports/process-bridge.ts'

const BLOB_PREFIX = new TextEncoder().encode('\0berry-blob-v1:')

type BlobState = {
  bytes: Uint8Array
  expected?: number
  header?: number
}

export class TextBridge implements ProcessBridge {
  private readonly blobs = new Map<'stdout' | 'stderr', BlobState>()

  accept(event: ByteEvent): readonly ProcessFrame[] {
    const pending = this.blobs.get(event.kind)
    if (pending !== undefined) return this.continueBlob(event.kind, pending, event.bytes)
    if (prefixOf(event.bytes, BLOB_PREFIX)) {
      const state = { bytes: copy(event.bytes) }
      this.blobs.set(event.kind, state)
      return this.continueBlob(event.kind, state, new Uint8Array())
    }
    return [decode(event.kind, event.bytes)]
  }

  finish(): readonly ProcessFrame[] {
    const frames: ProcessFrame[] = []
    for (const stream of ['stdout', 'stderr'] as const) {
      const state = this.blobs.get(stream)
      if (state === undefined) continue
      frames.push({ stream, part: { kind: 'bytes', bytes: state.bytes } })
    }
    this.blobs.clear()
    return frames
  }

  private continueBlob(
    stream: 'stdout' | 'stderr',
    state: BlobState,
    bytes: Uint8Array,
  ): readonly ProcessFrame[] {
    if (bytes.byteLength > 0) state.bytes = concat(state.bytes, bytes)
    if (state.expected === undefined) {
      if (!prefixOf(state.bytes, BLOB_PREFIX)) {
        this.blobs.delete(stream)
        return [decode(stream, state.bytes)]
      }
      const newline = state.bytes.indexOf(10, BLOB_PREFIX.byteLength)
      if (newline < 0) return []
      const length = new TextDecoder().decode(state.bytes.slice(BLOB_PREFIX.byteLength, newline))
      if (!/^(?:0|[1-9][0-9]*)$/.test(length)) {
        this.blobs.delete(stream)
        return [{ stream, part: { kind: 'bytes', bytes: state.bytes } }]
      }
      const expected = Number(length)
      if (!Number.isSafeInteger(expected)) {
        this.blobs.delete(stream)
        return [{ stream, part: { kind: 'bytes', bytes: state.bytes } }]
      }
      state.expected = expected
      state.header = newline + 1
    }
    const header = state.header!
    const expected = state.expected!
    const actual = state.bytes.byteLength - header
    if (actual < expected) return []
    this.blobs.delete(stream)
    if (actual !== expected) return [{ stream, part: { kind: 'bytes', bytes: state.bytes } }]
    return [{ stream, part: { kind: 'bytes', bytes: state.bytes.slice(header) } }]
  }
}

function decode(stream: 'stdout' | 'stderr', bytes: Uint8Array): ProcessFrame {
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      return Object.freeze({ stream, part: Object.freeze({ kind: 'bytes', bytes }) })
    }
    const trimmed = text.trim()
    if (trimmed.length > 0) {
      try {
        const value: unknown = JSON.parse(trimmed)
        if (isJson(value)) {
          return Object.freeze({ stream, part: Object.freeze({ kind: 'json', value: json(value) }) })
        }
      } catch {
        // Valid UTF-8 that is not one complete JSON value remains text.
      }
    }
    return Object.freeze({ stream, part: Object.freeze({ kind: 'text', text }) })
}

function prefixOf(value: Uint8Array, prefix: Uint8Array): boolean {
  const length = Math.min(value.byteLength, prefix.byteLength)
  for (let index = 0; index < length; index += 1) {
    if (value[index] !== prefix[index]) return false
  }
  return true
}

function concat(left: Uint8Array, right: Uint8Array): Uint8Array {
  const result = new Uint8Array(left.byteLength + right.byteLength)
  result.set(left)
  result.set(right, left.byteLength)
  return result
}

function copy(value: Uint8Array): Uint8Array {
  return value.slice()
}
