import type {SessionUpdate} from '@agentclientprotocol/sdk'
import type {Transcript, TranscriptEntry} from '../../machine/ports/transcript.ts'
import {encode, immutable, type Json} from '../../machine/memory/value.ts'
import {reference, type Reference} from '../../machine/memory/reference.ts'

// Historical native UI, approvals and links stay inert text. No ACP payload is
// sent to the live surface/action interpreters in the shared conversation feed.
export async function appendTranscript(writer: TranscriptWriter, update: SessionUpdate) {
  if (update.sessionUpdate === 'user_message_chunk' || update.sessionUpdate === 'agent_message_chunk') {
    const content = update.content
    const text = content.type === 'text' ? content.text : content.type === 'resource_link' ? `[Native resource: ${content.name}]`
      : content.type === 'resource' ? 'text' in content.resource ? content.resource.text : '[Native attachment]' : `[Native ${content.type}]`
    // Bounded entries keep each retained chunk independently readable.
    for (let offset = 0; offset < text.length;) {
      let end = Math.min(offset + 16384, text.length)
      if (end < text.length && text.charCodeAt(end - 1) >= 0xd800 && text.charCodeAt(end - 1) <= 0xdbff
        && text.charCodeAt(end) >= 0xdc00 && text.charCodeAt(end) <= 0xdfff) end--
      await writer.append({role: update.sessionUpdate === 'user_message_chunk' ? 'user' : 'assistant', text: text.slice(offset, end),
        ...(update.messageId ? {nativeId: update.messageId} : {})})
      offset = end
    }
  } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
    await writer.append({role: 'activity', nativeId: update.toolCallId,
      text: [update.title, update.status].filter(Boolean).join(' — ').slice(0, 4096) || 'Native operation'})
  } else if (update.sessionUpdate === 'plan') {
    await writer.append({role: 'activity', text: update.entries.map(entry => `${entry.status}: ${entry.content}`).join('\n').slice(0, 16384)})
  }
}

// Immutable Content chunks, with backpressure supplied by the producer. These
// are imported observations, never synthesized execution or user-input events.
export class TranscriptWriter {
  readonly #retain: (value: Json) => Promise<string>
  readonly #source: Json
  readonly #capture: string
  #chunks: Reference[] = []
  #entries: TranscriptEntry[] = []
  #bytes = 0
  #chunkBytes = 0
  #count = 0
  #closed = false
  constructor(retain: (value: Json) => Promise<string>, source: Json, capture: string) {this.#retain = retain; this.#source = immutable(source); this.#capture = capture}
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
    await this.#flush()
    const manifest: Transcript = {type: 'conversation.transcript', version: 1, source: this.#source, capture: this.#capture,
      coverage, entries: this.#count, chunks: this.#chunks, ...(reason ? {reason} : {})}
    const retained = reference(await this.#retain(manifest))
    this.#closed = true; return retained
  }
}
