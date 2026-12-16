import type {FileReader} from '../../runtime/memory/file.ts'
import {isReference, reference} from '../../runtime/memory/reference.ts'
import {captureWithSize, jsonBytes, type Value} from '../../runtime/memory/value.ts'
import type {GenerationInput} from '../../runtime/models/generation.ts'
import {canReopenFiles, contextReader, toolMedia} from '../../runtime/models/tool-result.ts'
import type {Logger} from '../../utils/log.ts'
import {isObject} from '../../utils/object.ts'
import {fileData, modelPart, type ModelInputAccess, type Parts} from './content.ts'
import {RequestSizeError} from './generation-contract.ts'
import {MediaRepresentationError} from './media-representation-error.ts'

type Slot = {content: Value[]; index: number; file: FileReader; ref: string; task: boolean}

// Consecutive media reads form one comparison. On a full replay it must
// survive intervening text work until a new comparison or user request.
function activeMedia(input: GenerationInput) {
  const files = new Map<string, 'comparison' | 'latest' | 'selected'>()
  for (let i = input.turns.length; i >= 0; i--) {
    const observation = input.turns[i] ?? input
    const previous = input.turns[i - 1]
    const newest = !files.size
    let found = false
    for (const result of [...previous?.results ?? [], ...observation.notifications]) {
      for (const part of toolMedia(result)?.parts ?? []) {
        if (!isReference(part.file)) continue
        const ref = part.file.$ref
        if (!files.has(ref)) files.set(ref, newest ? 'latest' : 'comparison')
        found = true
      }
    }
    if (newest && found) {
      for (const call of previous?.response.calls ?? []) {
        if (call.binding !== contextReader.id || !('input' in call) || !isObject(call.input) || !isReference(call.input.file)) continue
        const ref = call.input.file.$ref
        if (files.has(ref)) files.set(ref, 'selected')
      }
    }
    if (observation.userInput || !newest && !found) return {files, task: false}
  }
  return {files, task: !files.size && !input.epoch}
}

// The signed conversation authenticates file descriptors. Only the chosen
// request (which may be a WebSocket suffix) determines which bytes to load.
export class RequestMedia {
  readonly readers = new Map<string, FileReader>()
  readonly #input: GenerationInput
  readonly #limit: number
  readonly #ctx: ModelInputAccess
  readonly #render: (parts: Parts) => string | Value[]

  constructor(input: GenerationInput, limit: number, ctx: ModelInputAccess, render: (parts: Parts) => string | Value[]) {
    this.#input = input
    this.#limit = limit
    this.#ctx = ctx
    this.#render = render
  }

  #block(file: FileReader, raw: string) {
    return this.#render([modelPart({mediaType: file.mediaType, filename: file.filename, raw})])[0]!
  }

  async prepare<T extends Value>(wire: T, log?: Logger): Promise<T> {
    // Capture the selected transport envelope once, including protocol fields
    // and tool schemas. Substituting native blocks changes only their own cost.
    let captured
    try {captured = captureWithSize(wire, this.#limit)}
    catch (error) {
      if (!this.#input.turns.length) RequestSizeError.fixed(error, this.#limit)
      throw error
    }
    const body = captured.value as T
    if (!this.readers.size) return body
    if (!isObject(body)) throw new Error('Expected a model request')
    const key = Array.isArray(body.input) ? 'input' : 'messages'
    const messages = body[key]
    if (!Array.isArray(messages)) throw new Error('Expected provider messages')
    const slots: Slot[] = []
    // Only native user content and nested tool results can carry our markers.
    // A similar object inside arguments or a schema is never a file request.
    const project = (blocks: readonly Value[]): Value[] => {
      const content = blocks.slice()
      for (const [index, block] of content.entries()) {
        if (!isObject(block)) continue
        if (block.type === 'tool_result' && Array.isArray(block.content)) content[index] = {...block, content: project(block.content)}
        if (typeof block.retained !== 'string') continue
        const file = this.readers.get(block.retained)
        if (!file) throw new Error('Missing retained file operand')
        slots.push({content, index, file, ref: block.retained, task: block.task === true})
      }
      return content
    }
    const projected = messages.map((message: Value) =>
      isObject(message) && message.role === 'user' && Array.isArray(message.content)
        ? {...message, content: project(message.content)} : message)
    if (!slots.length) return body
    const request = Object.assign({}, body, {[key]: projected})
    const canRead = canReopenFiles(this.#input.tools)
    const requiredFiles = new Set(slots.filter(slot => slot.task && !canRead).map(slot => slot.ref))
    const active = activeMedia(this.#input)
    const seen = new Set<string>()
    const candidates = []
    let total = captured.bytes, minimum = total
    // Prefer explicit reads, then the newest observation. Each omitted file
    // stays named where the model would otherwise have seen its native block.
    for (const slot of slots.reverse()) {
      const {content, index, file, ref, task} = slot
      const priority = active.files.get(ref)
      const size = jsonBytes(content[index]!)
      const duplicate = seen.has(ref)
      seen.add(ref)
      let bytes = 0, reason: string
      try {
        bytes = jsonBytes(this.#block(file, '')) + 4 * Math.ceil(file.bytes / 3)
        reason = bytes > this.#limit ? 'This file exceeds the selected request limit. Use a smaller representation.'
          : canRead && priority !== 'selected' ? 'Request byte limit. Open separately with context_read using file.'
          : 'The file does not fit this request. Use a smaller representation.'
      } catch (error) {
        if (!(error instanceof MediaRepresentationError) || !this.#input.tools.length) throw error
        reason = error.message
      }
      const current = !duplicate && (task ? active.task : priority !== undefined)
      // Only a missing new observation needs a refusal. Repeating earlier
      // notices can itself displace the file explicitly requested next.
      const text = current && priority !== 'comparison'
        ? JSON.stringify({presented: false, file: reference(ref), reason}) : 'Earlier attachment'
      const note = this.#render([{text}])[0]!
      const omitted = jsonBytes(note)
      content[index] = note
      minimum += omitted - size
      // Prior receipts outside the active comparison stay addressable by ID.
      const eligible = !duplicate && bytes > 0 && (current || !canRead)
      total += (eligible ? bytes : omitted) - size
      if (!eligible) continue
      const cost = bytes - omitted
      const required = cost <= 0 || !this.#input.tools.length || requiredFiles.has(ref)
      if (required) minimum += cost
      candidates.push({...slot, cost, required, selected: priority === 'selected'})
    }
    if (minimum > this.#limit) {
      // The leading instructions, task and tool declarations survive every
      // history cut. A resumed stream has no such local prefix.
      const first = messages.findIndex(message => isObject(message) && message.role === 'user')
      const fixedBytes = !this.#input.turns.length ? minimum : body.previous_response_id || first < 0 ? 0
        : jsonBytes(Object.assign({}, body, {[key]: projected.slice(0, first + 1)})) +
          candidates.reduce((sum, slot) => sum + (slot.task && slot.required ? slot.cost : 0), 0)
      throw new RequestSizeError({limitBytes: this.#limit, requestBytes: minimum, attachments: seen.size, fixedBytes})
    }
    let actual = minimum, attached = 0
    for (const {file, content, index, cost, required} of candidates.sort((a, b) => Number(b.selected) - Number(a.selected))) {
      if (!required && actual + cost > this.#limit) continue
      if (!required) actual += cost
      content[index] = this.#block(file, await fileData(file, this.#ctx.signal))
      attached++
    }
    log?.emit('debug', 'generation.media', {count: seen.size, active: attached, bytes: actual, capacity: this.#limit, overflow: Math.max(0, total - this.#limit)})
    if (attached < candidates.length) {
      this.#ctx.progress?.({phase: 'running', bytes: actual, detail: `Request size · ${total} → ${actual} bytes · ${attached}/${candidates.length} files attached`})
    }
    return request
  }
}
