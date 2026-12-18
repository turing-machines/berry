import type {GenerationInput} from '../../runtime/models/generation.ts'
import {toolMedia, type ToolCall, type ToolResult} from '../../runtime/models/tool-result.ts'
import {isReference} from '../../runtime/memory/reference.ts'
import {checkValueBytes, jsonBytes, ValueBytesExceeded, type Value} from '../../runtime/memory/value.ts'
import {MediaType} from '../../utils/media-type.ts'
import {isObject, sameValue} from '../../utils/object.ts'
import {isFileVersion} from '../../utils/workspace-patch.ts'
import {readPart} from '../content/parts.ts'
import {RequestMedia} from './request-media.ts'
import {contentParts, type ModelInputAccess, type Parts} from './content.ts'
import {MediaRepresentationError} from './media-representation-error.ts'
import {fileText} from './text-input.ts'

// Build a provider view of delivered content. The accepted outcome stays
// immutable. Inline bytes appear only in a native block, never in tool prose.
export async function generationMedia<T extends Value>(input: GenerationInput, modalities: readonly string[], requestBytes: number,
  ctx: ModelInputAccess, render: (parts: Parts) => string | T[]) {
  const files = new RequestMedia(input, requestBytes, ctx, render)
  const content = await contentParts(input.input, modalities, requestBytes, ctx, {readers: files.readers, task: true, toolOperands: input.tools.length > 0})
  // An async admission and its later completion share a Call ID. Only the
  // receipt carrying the content can introduce media into a signed prefix.
  const media = new Map<ToolResult, T[]>()
  const attachments = new Map<string, Value>()
  const observations = new Map<string, Value>()
  // Omit only lines still visible at the same path, version and position.
  // The original call remains readable even when its whole range overlaps.
  type Window = {offset: number; end: number; content: string}
  const shown = new Map<string, Window | Map<number, string>>()
  function windowLines({offset, end, content}: Window) {
    const lines = content.split(/(?<=\n)/)
    return offset + lines.length === end ? lines : []
  }
  function observation<R extends ToolResult>(result: R, call?: ToolCall): R {
    if (result.id === null || result.portMessage || result.outcome?.status !== 'completed' || result.outcome.partial) return result
    const value = result.outcome.value
    if (!isObject(value) || value.pruned === true) return result
    const visible = {alreadyVisible: true, call: result.id}
    if (typeof value.content !== 'string' || !isFileVersion(value.version)) {
      // Compare observations only after execution. Even identical commands
      // may still change state or return a different result.
      if (!call || !('input' in call)) return result
      const key = JSON.stringify([call.binding, call.input])
      const previous = observations.get(key)
      observations.set(key, value)
      if (!sameValue(previous, value)) return result
      return jsonBytes(value) <= jsonBytes(visible) ? result : {...result, outcome: {status: 'completed', value: visible}}
    }
    const {content, path, offset, version, total_lines} = value
    const end = value.next ?? total_lines
    if (!content || typeof path !== 'string' || typeof offset !== 'number' || typeof total_lines !== 'number' || typeof end !== 'number') return result
    const key = version + path
    const previous = shown.get(key)
    const window = {content, offset, end}
    // Most versions occur once. Build a line index only when a second
    // observation of the same version could actually reuse it.
    if (!previous) {shown.set(key, window); return result}
    const seen = previous instanceof Map ? previous : new Map<number, string>()
    if (!(previous instanceof Map)) {
      windowLines(previous).forEach((line, i) => seen.set(previous.offset + i, line))
      shown.set(key, seen)
    }
    const lines = windowLines(window)
    const unseen = []
    let start = 0
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!
      if (seen.get(offset + i) !== line) {
        seen.set(offset + i, line)
        continue
      }
      if (start < i) unseen.push({offset: offset + start, content: lines.slice(start, i).join('')})
      start = i + 1
    }
    if (!start) return result
    if (start < lines.length) unseen.push({offset: offset + start, content: lines.slice(start).join('')})
    const replacement = unseen.length ? {unseen, call: result.id} : visible
    if (jsonBytes(content) <= jsonBytes(replacement)) return result
    const {content: _, ...rest} = value
    return {...result, outcome: {status: 'completed', value: {...rest, ...replacement}}}
  }

  let remaining = requestBytes
  async function present<R extends ToolResult>(result: R, call?: ToolCall): Promise<R> {
    const attachment = toolMedia(result)
    if (!attachment) return observation(result, call)
    const blocks: T[] = []
    let repeated = 0
    for (const part of attachment.parts) {
      // Only an identical, successfully presented part can stand in for a
      // later one. A different annotation or declaration still needs validation.
      const key = typeof part.raw === 'string' ? part.raw : undefined
      if (key && sameValue(attachments.get(key), part)) {
        repeated++
        continue
      }
      const refusal = MediaRepresentationError.modality(new MediaType(part.mediaType), modalities)
      // Previously observed tool exchanges keep their signed provider prefix.
      // The receipt already exposes the reference even to a text-only model.
      if (refusal && !attachment.delivered && isReference(part.file)) continue
      const described = isReference(part.file) && part.filename && part.bytes !== undefined && !part.metadata
      let projected: string | T[], bytes: number
      try {
        const parsed = 'raw' in part ? readPart(part) : undefined
        const text = parsed && 'raw' in parsed ? fileText(parsed) : undefined
        if (text === undefined && refusal) throw refusal
        const parts = await contentParts({parts: [text === undefined ? part : {text}]}, modalities, remaining, ctx, files)
        // The tool receipt already presents the file descriptor alongside the native block.
        projected = render(described && typeof parts !== 'string'
          ? parts.filter(item => 'mime' in item) : parts)
        bytes = jsonBytes(projected)
        checkValueBytes(bytes, remaining)
        if (key) attachments.set(key, part)
      } catch (error) {
        // Shrinking earlier receipts cannot make an oversized first result fit.
        const reason = error instanceof ValueBytesExceeded && !media.size
          ? new MediaRepresentationError('This tool result exceeds the selected request limit') : error
        if (!(reason instanceof MediaRepresentationError)) throw error
        projected = render([{text: JSON.stringify(reason.describe({file: part.file, filename: part.filename, mediaType: part.mediaType}))}])
        bytes = jsonBytes(projected)
      }
      if (!Array.isArray(projected)) throw new Error('Expected provider content blocks')
      remaining -= bytes
      blocks.push(...projected)
    }
    const {description} = attachment
    const value = repeated === attachment.parts.length && !attachment.delivered && isObject(description)
      ? {...description, alreadyVisible: true} : description
    const projected = {...result, outcome: {status: 'completed', value}}
    if (blocks.length) media.set(projected, blocks)
    return projected
  }

  // Replay in observation order. Compacted epochs contain only descriptors.
  async function results<R extends ToolResult>(items: readonly R[], calls?: readonly ToolCall[]) {
    const projected: R[] = []
    for (const [i, item] of items.entries()) projected.push(await present(item, calls?.[i]))
    return projected
  }
  const turns = []
  for (const turn of input.turns) {
    turns.push({...turn, notifications: await results(turn.notifications), results: await results(turn.results, turn.response.calls)})
  }
  return {content, input: {...input, turns, notifications: await results(input.notifications)}, media, files}
}
