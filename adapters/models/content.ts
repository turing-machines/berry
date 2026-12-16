import {checkValueBytes, type Value} from '../../runtime/memory/value.ts'
import type {FileAccess, InvocationContext} from '../../runtime/control/executor.ts'
import {FileRefusal, type FileReader} from '../../runtime/memory/file.ts'
import {isReference} from '../../runtime/memory/reference.ts'
import {MediaType} from '../../utils/media-type.ts'
import {PartContext} from '../content/part-context.ts'
import {readPart, type Part as ContentPart, type Metadata} from '../content/parts.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {refuseEncodedText, textLeaves} from './text-input.ts'
import {MediaRepresentationError} from './media-representation-error.ts'

type Part = Readonly<{text: string}> | Readonly<{mime: MediaType; source: Readonly<{raw: string} | {url: string} | {retained: string; task?: true}>; filename?: string}>
export type Parts = string | readonly Part[]
export type ModelInputAccess = Readonly<{signal: AbortSignal; content: FileAccess}> & Pick<InvocationContext, 'progress'>
type Projection = {readers: Map<string, FileReader>; task?: true; toolOperands?: boolean}

// The caller budgets the complete representation before opening the stream.
// Interrupted reads must never be encoded as a shorter, successful attachment.
export async function fileData(file: FileReader, signal: AbortSignal): Promise<string> {
  signal.throwIfAborted()
  const bytes = Buffer.allocUnsafe(file.bytes)
  let offset = 0
  try {
    for await (const chunk of file.read(0, file.bytes, signal)) {
      bytes.set(chunk, offset)
      offset += chunk.byteLength
    }
  } catch {
    signal.throwIfAborted()
    throw new FileRefusal('file_read_failed', 'The retained file could not be read. Check its session file grant and stored content.')
  }
  signal.throwIfAborted()
  if (offset !== file.bytes) throw new FileRefusal('file_incomplete', 'The retained file is incomplete. Restore the original file and retry.')
  return bytes.toString('base64')
}

// File operands are meaningful only inside an explicit content envelope.
// Structured classification state may contain several such observations.
// One byte allowance covers all reads; annotations never supply file identity.
export async function modelFiles(input: Value, modalities: readonly string[], requestBytes: number, ctx: ModelInputAccess,
  projection?: Projection): Promise<Value> {
  const files = projection?.readers
  let remaining = requestBytes - Buffer.byteLength(JSON.stringify(input))
  async function visit(value: Value): Promise<Value> {
    ctx.signal.throwIfAborted()
    if (value === null || typeof value !== 'object') return value
    if (!isObject(value)) {
      const items: Value[] = []
      for (const item of value) items.push(await visit(item))
      return items
    }
    if (!hasKeys(value, ['parts']) || !Array.isArray(value.parts)) {
      const entries: [string, Value][] = []
      for (const [key, item] of Object.entries(value)) entries.push([key, await visit(item)])
      return Object.fromEntries(entries)
    }
    const parts: Value[] = []
    for (const part of value.parts) {
      if (!isObject(part) || !Object.hasOwn(part, 'file')) {parts.push(part); continue}
      if (!isReference(part.file) || !hasKeys(part, ['file'], ['filename', 'mediaType', 'bytes', 'metadata'])
        || part.metadata !== undefined && !isObject(part.metadata))
        throw new FileRefusal('invalid_file', 'Use a retained file reference with its original metadata in the content part.')
      let file = files?.get(part.file.$ref)
      if (!file) {
        try {file = await ctx.content.open(part.file.$ref, ctx.signal)}
        catch {
          ctx.signal.throwIfAborted()
          throw new FileRefusal('file_unavailable', 'The retained file is unavailable to this call. Supply the original file reference with its session grant.')
        }
      }
      if (part.mediaType !== undefined && part.mediaType !== file.mediaType || part.filename !== undefined && part.filename !== file.filename
        || part.bytes !== undefined && part.bytes !== file.bytes)
        throw new FileRefusal('file_mismatch', 'The declared name, media type or byte count differs from the retained file. Use the original file descriptor.')
      // Keep the original operand available to tool calls alongside the actual
      // provider-native media. Preserve the caller's annotations alongside the
      // filename, media type and byte length confirmed by the file reader.
      const described = PartContext.present({file: part.file, filename: file.filename, mediaType: file.mediaType, bytes: file.bytes,
        ...(part.metadata && {metadata: part.metadata as Metadata})})
      const mime = new MediaType(file.mediaType)
      const refusal = MediaRepresentationError.modality(mime, modalities)
      if (refusal && !projection?.toolOperands) throw refusal
      for (const item of described) {
        if (!('file' in item)) parts.push(item)
        else parts.push({text: JSON.stringify(refusal ? refusal.describe(item) : item)})
      }
      if (refusal) continue
      // Binary native blocks have a known encoded length. Keep their verified
      // operands until the adapter has selected the actual transport request.
      if (files && !mime.textual) {
        files.set(part.file.$ref, file)
        parts.push({file: part.file, filename: file.filename, bytes: file.bytes, mediaType: file.mediaType})
        continue
      }
      const encoded = 4 * Math.ceil(file.bytes / 3)
      checkValueBytes(encoded, remaining)
      remaining -= encoded
      parts.push({filename: file.filename, mediaType: file.mediaType, raw: await fileData(file, ctx.signal)})
    }
    return {parts}
  }
  return visit(input)
}

// Only the explicit envelope denotes attachments. Other objects stay JSON;
// a URL nested in routine data must never become a provider fetch.
export async function contentParts(input: Value, modalities: readonly string[], requestBytes: number,
  ctx: ModelInputAccess, projection?: Projection): Promise<Parts> {
  if (!isObject(input) || !Object.hasOwn(input, 'parts')) {
    refuseEncodedText(textLeaves(input, '$'))
    return typeof input === 'string' ? input : JSON.stringify(input)
  }
  if (!hasKeys(input, ['parts']) || !Array.isArray(input.parts) || !input.parts.length) throw new Error('Invalid content envelope')
  const resolved = await modelFiles(input, modalities, requestBytes, ctx, projection) as {parts: Value[]}
  return resolved.parts.flatMap<Part>((part, index) => {
    ctx.signal.throwIfAborted()
    const parsed = readPart(part)
    if ('file' in parsed) return [{mime: new MediaType(parsed.mediaType), source: {retained: parsed.file.$ref, ...(projection?.task && {task: true as const})}}]
    const values = PartContext.present(parsed).map(modelPart)
    for (const value of values) {
      if ('mime' in value) {
        const refusal = MediaRepresentationError.modality(value.mime, modalities)
        if (refusal) throw refusal
      } else refuseEncodedText([[`$.parts[${index}]`, value.text]])
    }
    return values
  })
}

// Parse the wire-independent part once for generation, classification and image fitting.
export function modelPart(part: ContentPart): Part {
  if ('text' in part) return {text: part.text}
  if ('data' in part) return {text: JSON.stringify(part.data)}
  if ('file' in part) throw new Error('Retained file must be opened by its owning call')
  const source = 'raw' in part ? {raw: part.raw} : {url: part.url}
  return {mime: new MediaType(part.mediaType), source, ...(part.filename === undefined ? {} : {filename: part.filename})}
}
