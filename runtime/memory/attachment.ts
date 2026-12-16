import {interrupted} from '../../utils/promise.ts'
import {capture, copyWithSize, type Value} from './value.ts'
import {PreparedFile, type ByteSource, type FileMetadata} from './file.ts'

export type Attachment = FileMetadata & Readonly<{at: string; source: ByteSource}>
export type Attachments = AsyncIterable<Attachment> | readonly Attachment[]
// File descriptors belong to one submitted value, independently of port occupancy.
function checkCount(count: number) {
  if (count > 64) throw new Error('Attachment count limit reached')
}

// A finite selection belongs to the submitted command. A streaming producer
// supplies each descriptor on demand. Neither form opens the selected byte sources here.
export function attachmentStream(attachments: Attachments): AsyncIterable<Attachment> {
  if (Symbol.asyncIterator in attachments) return attachments
  checkCount(attachments.length)
  const selected = attachments.map(({at, filename, mediaType, bytes, sha256, source}) =>
    ({at, filename, mediaType, source, ...(bytes !== undefined && {bytes}), ...(sha256 !== undefined && {sha256})}))
  return (async function* () {yield* selected})()
}

// The caller selects a null slot in its own JSON input. No path in the input
// can select a server file, another session's upload or an existing digest.
function slot(input: Value, at: string): {object: object; key: string} | null {
  if (typeof at !== 'string' || at.length > 4096 || /~(?![01])/.test(at) || (at && !at.startsWith('/')))
    throw new Error('Invalid attachment JSON pointer')
  if (!at) {if (input !== null) throw new Error('Attachment slot must be null'); return null}
  const path = at.slice(1).split('/').map(word => word.replaceAll('~1', '/').replaceAll('~0', '~'))
  let item = input
  for (const [index, key] of path.entries()) {
    if (item === null || typeof item !== 'object' || !Object.hasOwn(item, key)
      || Array.isArray(item) && !/^(0|[1-9][0-9]*)$/.test(key)) throw new Error('Missing attachment slot')
    const next = (item as {[key: string]: Value})[key]!
    if (index === path.length - 1) {
      if (next !== null) throw new Error('Attachment slot must be null')
      return {object: item, key}
    }
    item = next
  }
  throw new Error('Missing attachment slot')
}

export async function withAttachments<T>(original: Value, attachments: Attachments,
  valueBytes: number, signal: AbortSignal,
  prepare: (attachment: Attachment, ramBytes: number) => Promise<PreparedFile>,
  accept: (input: Value, files: readonly PreparedFile[]) => Promise<T>): Promise<T> {
  let input = copyWithSize(original, valueBytes).value, ram = valueBytes
  const files: PreparedFile[] = []
  const iterator = attachmentStream(attachments)[Symbol.asyncIterator]()
  try {
    for (;;) {
      const next = await interrupted(iterator.next(), signal)
      if (next.done) break
      const attachment = next.value
      signal.throwIfAborted()
      checkCount(files.length + 1)
      const position = slot(input, attachment.at)
      const file = await prepare(attachment, ram)
      files.push(file)
      if (!file.handle) ram -= file.part.bytes + file.content.bytes
      if (ram < 0) throw new Error('Volatile retained content capacity is exhausted')
      if (position) Object.defineProperty(position.object, position.key, {value: file.part.file, enumerable: true, configurable: true, writable: true})
      else input = file.part.file
    }
    signal.throwIfAborted()
    return await accept(capture(input, valueBytes), files)
  } finally {
    void Promise.resolve().then(() => iterator.return?.()).catch(() => {})
    await Promise.all(files.map(file => file.discard()))
  }
}
