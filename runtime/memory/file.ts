import {createHash} from 'node:crypto'
import {Content} from './content.ts'
import {isDigest, reference, referenceSchema, type Reference} from './reference.ts'
import type {Value} from './value.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {interrupted} from '../../utils/promise.ts'

export const filePageBytes = 1 << 20, fileByteLimit = 8 * 1024 ** 3
export type FileMetadata = Readonly<{filename: string; mediaType: string; bytes?: number; sha256?: string}>
export type FileManifest = Readonly<{type: 'file'; filename: string; mediaType: string; bytes: number; sha256: string}>
export const filePartFields = {file: referenceSchema, filename: {type: 'string'}, mediaType: {type: 'string'}, bytes: {type: 'integer', minimum: 0}} as const
export type FilePart = Readonly<{file: Reference; filename: string; mediaType: string; bytes: number}>
export type ByteSource = AsyncIterable<Uint8Array>
export type FilePageRange = Readonly<{index: number; size: number; offset: number; length: number}>
export type FileReader = FileManifest & Readonly<{size: number; read(offset: number, length: number, signal: AbortSignal): ByteSource}>
export type PageSink = Readonly<{handle: string; append(index: number, bytes: Uint8Array): Promise<void>; discard(): Promise<void>}>

// Only admission errors authored here can cross an adapter boundary without
// exposing a source URL, a storage path or the contents of a failed stream.
export class FileRefusal extends Error {
  readonly reason: string

  constructor(reason: string, message: string) {
    super(message)
    this.reason = reason
  }
}

function metadata({filename, mediaType, bytes, sha256}: FileMetadata, limit: number) {
  if (typeof filename !== 'string' || !filename || /[\/\\\u0000-\u001f\u007f]/u.test(filename) || Buffer.byteLength(filename) > 512)
    throw new FileRefusal('invalid_filename', 'Use a plain filename of up to 512 UTF-8 bytes without directory separators or control characters.')
  if (typeof mediaType !== 'string' || !/^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/.test(mediaType) || mediaType.length > 128)
    throw new FileRefusal('invalid_media_type', 'Use a media type in type/subtype form, at most 128 characters long.')
  if (!Number.isSafeInteger(limit) || limit < 0 || bytes !== undefined && (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > limit))
    throw new FileRefusal('invalid_file_size', 'Check the file size and the available byte allowance for retained files.')
  if (sha256 !== undefined && !isDigest(sha256)) throw new FileRefusal('invalid_digest', 'Supply a valid SHA-256 digest for the original file.')
  return {filename, mediaType, bytes, sha256}
}

export function readManifest(value: Value): FileManifest {
  if (!isObject(value) || !hasKeys(value, ['type', 'bytes', 'sha256', 'filename', 'mediaType']) || value.type !== 'file'
    || typeof value.bytes !== 'number' || typeof value.sha256 !== 'string') throw new Error('Expected a retained file')
  const file = value as FileManifest
  metadata(file, fileByteLimit)
  return file
}

const verified = Symbol('verified immutable file')

// Only the owner of this upload can append physical pages. A digest identifies
// bytes and the ordinary Content root names their descriptor. Publication
// belongs to the caller's acceptance transaction after both checks succeed.
export class PreparedFile {
  readonly content: Content
  readonly part: FilePart
  readonly #sink: PageSink | undefined
  readonly #pages: readonly Uint8Array[]
  readonly #release: (() => void) | undefined
  #discarded: Promise<void> | undefined

  private constructor(proof: symbol, file: FileManifest, pages: readonly Uint8Array[], sink?: PageSink, release?: () => void) {
    if (proof !== verified) throw new Error('File has not been verified')
    this.content = new Content(file, 4096)
    this.part = Object.freeze({file: reference(this.content.ref), filename: file.filename, mediaType: file.mediaType, bytes: file.bytes})
    this.#sink = sink
    this.#pages = Object.freeze(pages)
    this.#release = release
    Object.freeze(this)
  }

  get handle() {return this.#sink?.handle}

  static async capture(source: ByteSource, specification: FileMetadata, limit: number, signal: AbortSignal, stage?: () => Promise<PageSink>, reservation?: {reserve(bytes: number): void; release(): void}): Promise<PreparedFile> {
    signal.throwIfAborted()
    const allowance = Math.min(fileByteLimit, limit)
    const {filename, mediaType, bytes: expected, sha256: identity} = metadata(specification, allowance)
    const maximum = expected ?? allowance
    if (expected !== undefined) reservation?.reserve(expected)
    const sink = stage && await stage()
    try {
      signal.throwIfAborted()
      const hash = createHash('sha256'), pages: Uint8Array[] = []
      let page: Uint8Array | undefined, bytes = 0
      const flush = async (held: Uint8Array) => {
        hash.update(held)
        if (sink) await sink.append((bytes - held.length) / filePageBytes, held)
        else pages.push(held)
        page = undefined
      }
      const iterator = source[Symbol.asyncIterator]()
      try {
        for (;;) {
          const next = await interrupted(iterator.next(), signal)
          if (next.done) break
          const chunk = next.value
          signal.throwIfAborted()
          if (!(chunk instanceof Uint8Array) || bytes + chunk.length > maximum)
            throw new FileRefusal('file_too_large', `Retained file exceeds its byte allowance of ${maximum} bytes. Select a smaller file.`)
          if (expected === undefined) reservation?.reserve(chunk.length)
          for (let offset = 0; offset < chunk.length;) {
            const used = bytes % filePageBytes, count = Math.min(filePageBytes - used, chunk.length - offset)
            if (!page || used + count > page.length) {
              // Unknown resident streams grow with the bytes received.
              const capacity = reservation && expected === undefined ? Math.max(used * 2, used + count) : filePageBytes
              const next = new Uint8Array(Math.min(capacity, filePageBytes, maximum - bytes + used))
              if (page) next.set(page.subarray(0, used))
              page = next
            }
            page.set(chunk.subarray(offset, offset + count), used)
            offset += count
            bytes += count
            if (used + count === filePageBytes) {await flush(page); signal.throwIfAborted()}
          }
        }
      } finally {
        // A native producer may ignore cancellation. Request its release and
        // retain no dependency on that producer's unbounded pending next().
        const stopped = iterator.return?.()
        if (stopped) void Promise.resolve(stopped).catch(() => {})
      }
      if (page) await flush(page.length === bytes % filePageBytes ? page : page.slice(0, bytes % filePageBytes))
      signal.throwIfAborted()
      const sha256 = 'sha256:' + hash.digest('hex')
      if (expected !== undefined && bytes !== expected || identity !== undefined && identity !== sha256)
        throw new FileRefusal('file_mismatch', 'Retained file differs from its declared size or digest. Verify the original file and its metadata.')
      return new PreparedFile(verified, {type: 'file', filename, mediaType, bytes, sha256}, pages, sink, reservation?.release)
    } catch (error) {await sink?.discard(); throw error}
  }

  open(check: () => void, signal?: AbortSignal): FileReader {
    if (this.#sink) throw new Error('Open a stored file through its journal')
    return fileReader(this.content.value, range => {
      const page = this.#pages[range.index]
      if (!page) throw new Error('Retained file page is unavailable')
      return sliceFilePage(page, range)
    }, check, signal)
  }

  discard(): Promise<void> {
    return this.#discarded ??= Promise.resolve().then(() => this.#sink?.discard()).finally(this.#release)
  }
}

// Hand out an independent allocation. A view would retain the entire page
// when crossing a worker boundary or let native callers mutate volatile bytes.
export function sliceFilePage(page: Uint8Array, range: FilePageRange) {
  if (page.length !== range.size) throw new Error('Retained file page is incomplete')
  return new Uint8Array(page.subarray(range.offset, range.offset + range.length))
}

export function fileReader(value: Value, load: (range: FilePageRange) => Uint8Array | Promise<Uint8Array>, check: () => void, lifetime?: AbortSignal): FileReader {
  lifetime?.throwIfAborted()
  check()
  const manifest = readManifest(value), size = manifest.bytes
  return Object.freeze({...manifest, size, async *read(offset: number, length: number, request: AbortSignal) {
    const signal = lifetime ? AbortSignal.any([lifetime, request]) : request
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset < 0 || length < 0 || offset + length > size)
      throw new Error('Invalid retained file range')
    const end = offset + length
    check()
    signal.throwIfAborted()
    // Empty ranges still require the live grant, including at a nonzero offset.
    if (!length) return
    for (let index = Math.floor(offset / filePageBytes); index * filePageBytes < end; index++) {
      check()
      signal.throwIfAborted()
      const start = index * filePageBytes, first = Math.max(start, offset)
      const count = Math.min(end, start + filePageBytes) - first
      const page = load({index, size: Math.min(filePageBytes, size - start), offset: first - start, length: count})
      const bytes = await interrupted(Promise.resolve(page), signal)
      check()
      signal.throwIfAborted()
      if (bytes.length !== count) throw new Error('Retained file range is incomplete')
      yield bytes
    }
  }})
}
