import type {SessionUpdate} from '@agentclientprotocol/sdk'
import type {Transcript, TranscriptEntry} from '../../machine/ports/transcript.ts'
import {encode, immutable, type Json} from '../../machine/memory/value.ts'
import {reference, type Reference} from '../../machine/memory/reference.ts'
import {retainFile} from '../../machine/files.ts'
import {validateBase64} from '../../utils/base64.ts'
import {MediaType} from '../../utils/media-type.ts'
import {ACPReports} from './presentation.ts'

// Historical native UI and approvals stay inert. Obtained attachment bytes use
// common Content; native links do not borrow the current host's file authority.
export async function appendTranscript(writer: TranscriptWriter, update: SessionUpdate) {
  await writer.observe(update as Json)
  if (update.sessionUpdate === 'user_message_chunk' || update.sessionUpdate === 'agent_message_chunk') {
    const content = update.content
    if (content.type === 'image' || content.type === 'audio') {
      await writer.append({role: update.sessionUpdate === 'user_message_chunk' ? 'user' : 'assistant', text: '',
        content: {parts: [await writer.media(content.type, content.mimeType, content.data)]}, ...(update.messageId ? {nativeId: update.messageId} : {})})
      return
    }
    if (content.type === 'resource' && 'blob' in content.resource) {
      await writer.append({role: update.sessionUpdate === 'user_message_chunk' ? 'user' : 'assistant', text: '',
        content: {parts: [await writer.attachment(content.resource.mimeType ?? 'application/octet-stream', content.resource.blob)]},
        ...(update.messageId ? {nativeId: update.messageId} : {})})
      return
    }
    const text = content.type === 'text' ? content.text : content.type === 'resource_link' ? `[Native resource: ${content.name}]`
      : content.type === 'resource' ? 'text' in content.resource ? content.resource.text : '[Native attachment]' : '[Native content]'
    // Bounded entries keep each retained chunk independently readable.
    for (let offset = 0; offset < text.length;) {
      let end = Math.min(offset + 16384, text.length)
      const last = text.charCodeAt(end - 1)
      if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--
      await writer.append({role: update.sessionUpdate === 'user_message_chunk' ? 'user' : 'assistant', text: text.slice(offset, end),
        ...(update.messageId ? {nativeId: update.messageId} : {})})
      offset = end
    }
  } else {
    const report = writer.reports.update(update)
    if (report) await writer.append({role: 'activity', text: report.title, report,
      ...('toolCallId' in update ? {nativeId: update.toolCallId} : {})})
  }
}

// Immutable Content chunks, with backpressure supplied by the producer. These
// are imported observations, never synthesized execution or user-input events.
export class TranscriptWriter {
  readonly reports: ACPReports
  readonly #retain: (value: Json) => Promise<string>
  readonly #source: Json
  readonly #capture: string
  #chunks: Reference[] = []
  #entries: TranscriptEntry[] = []
  #bytes = 0
  #chunkBytes = 0
  #count = 0
  #updates: Json[] = []
  #updateChunks: Reference[] = []
  #updateBytes = 0
  #observed = 0
  #closed = false
  constructor(retain: (value: Json) => Promise<string>, source: Json, capture: string) {
    this.#retain = retain; this.#source = immutable(source); this.#capture = capture; this.reports = new ACPReports(capture, 100000)
  }
  async media(kind: 'image' | 'audio', mediaType: string, data: string) {
    if (new MediaType(mediaType).type !== kind) throw new Error('Native media type does not match its content')
    return this.attachment(mediaType, data, 'native-' + kind)
  }
  async attachment(mediaType: string, data: string, filename = 'native-attachment') {
    validateBase64(data)
    const bytes = Buffer.from(data, 'base64')
    const {file} = await retainFile(this.#retain, (async function* () {yield bytes})(), {mediaType, filename})
    return {mediaType, filename, file, bytes: bytes.length}
  }
  async observe(update: Json): Promise<void> {
    if (this.#closed) throw new Error('Transcript capture is closed')
    const bytes = Buffer.byteLength(encode(update))
    if (this.#bytes + bytes > 64 * 1048576 || this.#observed >= 100000) throw new Error('Transcript import allowance exceeded')
    if (this.#updateBytes + bytes > 131072 || this.#updates.length >= 512) await this.#flushUpdates()
    this.#bytes += bytes; this.#updateBytes += bytes; this.#observed++; this.#updates.push(immutable(update))
  }
  async #flushUpdates() {
    if (!this.#updates.length) return
    this.#updateChunks.push(reference(await this.#retain(this.#updates)))
    this.#updates = []; this.#updateBytes = 0
  }
  async append(entry: Omit<TranscriptEntry, 'ordinal'>): Promise<void> {
    if (this.#closed) throw new Error('Transcript capture is closed')
    const item = immutable({...entry, ordinal: this.#count}), bytes = Buffer.byteLength(encode(item))
    if (this.#bytes + bytes > 64 * 1048576 || this.#count >= 100000 || bytes > 262144) throw new Error('Transcript import allowance exceeded')
    if (this.#chunkBytes + bytes > 131072 || this.#entries.length >= 512) await this.#flush()
    this.#bytes += bytes; this.#chunkBytes += bytes; this.#count++; this.#entries.push(item)
  }
  async #flush() {
    if (!this.#entries.length) return
    this.#chunks.push(reference(await this.#retain(this.#entries)))
    this.#entries = []; this.#chunkBytes = 0
  }
  async finish(coverage: Transcript['coverage'], reason?: string): Promise<Reference> {
    if (this.#closed) throw new Error('Transcript capture is already closed')
    await this.#flush(); await this.#flushUpdates()
    const manifest: Transcript = {type: 'conversation.transcript', version: 1, source: this.#source, capture: this.#capture,
      coverage, entries: this.#count, chunks: this.#chunks, updates: this.#updateChunks, ...(reason ? {reason} : {})}
    const retained = reference(await this.#retain(manifest))
    this.#closed = true; return retained
  }
}
