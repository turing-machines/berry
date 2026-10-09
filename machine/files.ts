import {hasKeys, isObject} from '../utils/object.ts'
import {MediaType} from '../utils/media-type.ts'
import {validateBase64} from '../utils/base64.ts'
import {isReference, reference, type Reference} from './memory/memory.ts'
import type {ContentReader} from './memory/retained.ts'
import {byteDigest, type Json} from './memory/value.ts'

// A file is ordinary retained Content. Its manifest is published only after
// every chunk is durable; the reference is passed through explicit operands.
export const fileLimits = Object.freeze({chunkBytes: 1_048_576, bytes: 8_589_934_592})
export type RetainedFile = Readonly<{type: 'file'; format: 'chunked'; bytes: number; sha256: string;
  mediaType: string; filename: string; chunks: readonly Reference[]}>

export function readFile(value: Json): RetainedFile {
  if (!isObject(value) || !hasKeys(value, ['type', 'format', 'bytes', 'sha256', 'mediaType', 'filename', 'chunks'])
    || value.type !== 'file' || value.format !== 'chunked'
    || !Number.isSafeInteger(value.bytes) || Number(value.bytes) < 0 || Number(value.bytes) > fileLimits.bytes
    || typeof value.sha256 !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(value.sha256)
    || !Array.isArray(value.chunks) || value.chunks.length !== Math.ceil(Number(value.bytes) / fileLimits.chunkBytes)
    || value.chunks.some(chunk => !isReference(chunk))
    || typeof value.filename !== 'string' || !value.filename.trim() || value.filename.length > 255
    || /[\x00-\x1f\x7f/\\]/.test(value.filename)) throw new Error('Invalid retained file manifest')
  new MediaType(value.mediaType)
  return value as RetainedFile
}

// Failed imports can leave unlinked chunks, never a manifest claiming that an
// incomplete file exists. The supplied Content owner acknowledges every write.
export async function retainFile(retain: (value: Json) => Promise<string>, source: AsyncIterable<Uint8Array>,
  metadata: Readonly<{mediaType: string; filename: string}>, signal?: AbortSignal): Promise<Readonly<{file: Reference; manifest: RetainedFile}>> {
  const hash = byteDigest(), chunks: Reference[] = []
  let bytes = 0, used = 0
  const buffer = Buffer.alloc(fileLimits.chunkBytes), names = {mediaType: metadata.mediaType, filename: metadata.filename}
  readFile({type: 'file', format: 'chunked', bytes: 0, sha256: 'sha256:' + '0'.repeat(64), ...names, chunks: []})
  const flush = async () => {
    signal?.throwIfAborted()
    hash.update(buffer.subarray(0, used))
    chunks.push(reference(await retain(buffer.subarray(0, used).toString('base64'))))
    used = 0
  }
  for await (const input of source) {
    signal?.throwIfAborted()
    bytes += input.length
    if (!Number.isSafeInteger(bytes) || bytes > fileLimits.bytes) throw new Error('Retained file byte allowance exceeded')
    for (let offset = 0; offset < input.length;) {
      const size = Math.min(buffer.length - used, input.length - offset)
      buffer.set(input.subarray(offset, offset + size), used)
      used += size; offset += size
      if (used === buffer.length) await flush()
    }
  }
  if (used) await flush()
  signal?.throwIfAborted()
  const manifest = readFile({type: 'file', format: 'chunked', bytes, sha256: hash.finish(), ...names, chunks})
  return {file: reference(await retain(manifest)), manifest}
}

export async function* fileBytes(memory: ContentReader, file: RetainedFile, offset = 0, length = file.bytes - offset,
  signal?: AbortSignal): AsyncIterableIterator<Uint8Array> {
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > file.bytes)
    throw new Error('Invalid retained file range')
  const end = offset + length
  for (let index = Math.floor(offset / fileLimits.chunkBytes); index * fileLimits.chunkBytes < end; index++) {
    signal?.throwIfAborted()
    const value = await memory.get(file.chunks[index]!.$ref)
    if (typeof value !== 'string' || value.length > Math.ceil(fileLimits.chunkBytes / 3) * 4) throw new Error('Invalid retained file chunk')
    validateBase64(value)
    const chunk = Buffer.from(value, 'base64'), start = index * fileLimits.chunkBytes
    if (chunk.length !== Math.min(fileLimits.chunkBytes, file.bytes - start)) throw new Error('Retained file chunk length mismatch')
    yield chunk.subarray(Math.max(0, offset - start), Math.min(chunk.length, end - start))
  }
}
