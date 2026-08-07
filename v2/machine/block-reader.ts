import { projectExecution } from '../aci/program.ts'
import type { LlmMedia } from '../aci/types.ts'
import { BLOB, MESSAGE, blockId, blobId, createBlobId, decodeBlobRecord, type Block, type BlockId } from '../core/block.ts'
import { canonicalBytes, copyBytes, isRecord, type Bytes } from '../core/codec.ts'
import { BerryError, invariant } from '../core/fault.ts'
import { decodeMessage, messagePart } from '../core/message.ts'
import type { BlobStore } from '../ports/blob-store.ts'
import { StepView } from './tool-call.ts'

export class BlockReader {
  private readonly blobs: BlobStore

  constructor(blobs: BlobStore) {
    this.blobs = blobs
  }

  async materialize(view: StepView, id: BlockId): Promise<Bytes> {
    const block = await view.requireBlock(id)
    if (block.type === BLOB) {
      invariant(isRecord(block.payload) && typeof block.payload.blob === 'string', 'invalid_blob_record')
      const id = blobId(block.payload.blob)
      const bytes = await this.blobs.get(id)
      invariant(bytes !== undefined && bytes.byteLength === block.payload.size, 'missing_blob')
      invariant(createBlobId(bytes) === id, 'blob_mismatch')
      return bytes
    }
    invariant(block.type === MESSAGE, 'block_not_materializable')
    const message = decodeMessage(block.payload)
    invariant(message.role === 'system' || message.role === 'user' || message.role === 'assistant', 'block_not_materializable')
    invariant(message.parts.length === 1, 'multipart_not_materializable')
    const part = message.parts[0]!
    if (part.kind === 'text') return new TextEncoder().encode(part.text)
    if (part.kind === 'json') return canonicalBytes(part.value)
    const target = await view.requireBlock(part.block)
    invariant(target.type === BLOB, 'nested_message_not_materializable')
    return this.materialize(view, target.id)
  }

  async program(view: StepView, block: Block): Promise<Bytes> {
    const execution = projectExecution(block)
    if (execution.kind === 'invalid') throw new BerryError(execution.fault.code, execution.fault.detail)
    invariant(execution.kind === 'computer', 'block_not_executable', {
      block: block.id,
      expected: 'blob or one text part beginning #!, directly or in one Markdown fence',
      actual: execution.kind,
    })
    return execution.text === undefined
      ? this.materialize(view, block.id)
      : new TextEncoder().encode(execution.text)
  }

  async loadTargets(
    view: StepView,
    prefix: readonly Block[],
    selected: readonly Block[],
    window: readonly Block[],
    known: Map<BlockId, Block>,
  ): Promise<void> {
    const selectedIds = new Set(selected.map((block) => block.id))
    const queue: Array<Readonly<{ block: Block; expandTargets: boolean }>> = [
      ...prefix.map((block) => ({ block, expandTargets: true })),
      ...selected.map((block) => ({ block, expandTargets: false })),
      ...window.map((block) => ({ block, expandTargets: false })),
    ]
    const inspected = new Set<string>()
    for (let index = 0; index < queue.length; index += 1) {
      const item = queue[index]!
      const inspection = `${item.block.id}:${item.expandTargets}`
      if (inspected.has(inspection) || item.block.type !== MESSAGE) continue
      inspected.add(inspection)
      const payload = item.block.payload
      if (!isRecord(payload) || !Array.isArray(payload.parts)) continue
      const parts = payload.parts.map(messagePart)
      for (const part of parts) {
        if (part.kind !== 'block') continue
        let target = known.get(part.block)
        if (target === undefined) {
          target = await view.requireBlock(part.block)
          known.set(target.id, target)
        }
        if (target.type === MESSAGE && (item.expandTargets || selectedIds.has(target.id))) {
          queue.push({ block: target, expandTargets: false })
        }
      }
    }
  }

  async media(
    view: StepView,
    selected: readonly Block[],
    prefix: readonly Block[],
    path: readonly Block[],
  ): Promise<ReadonlyMap<BlockId, LlmMedia>> {
    const media = new Map<BlockId, LlmMedia>()
    const hydrate = async (block: Block, inspectMessage: boolean): Promise<void> => {
      if (block.type === BLOB) {
        if (media.has(block.id)) return
        const record = decodeBlobRecord(block.payload)
        const bytes = await this.blobs.get(record.blob)
        invariant(bytes !== undefined, 'missing_blob', record.blob)
        invariant(bytes.byteLength === record.size && createBlobId(bytes) === record.blob, 'blob_mismatch')
        media.set(block.id, Object.freeze({
          kind: 'media',
          block: block.id,
          blob: record.blob,
          mediaType: record.mediaType,
          size: record.size,
          bytes: copyBytes(bytes),
        }))
        return
      }
      if (!inspectMessage || block.type !== MESSAGE) return
      const message = decodeMessage(block.payload)
      if (message.role !== 'system' && message.role !== 'user' && message.role !== 'assistant') return
      for (const part of message.parts) {
        if (part.kind !== 'block') continue
        const target = await view.requireBlock(part.block)
        if (target.type === BLOB) await hydrate(target, false)
      }
    }

    for (const block of selected) await hydrate(block, true)
    for (const block of prefix) await hydrate(block, true)

    let lastAssistant = -1
    for (let index = 0; index < path.length; index += 1) {
      const block = path[index]!
      if (block.type === MESSAGE && isRecord(block.payload) && block.payload.role === 'assistant') lastAssistant = index
    }
    for (const block of path.slice(lastAssistant + 1)) {
      if (block.type !== MESSAGE || !isRecord(block.payload) || block.payload.role !== 'tool_result' || block.payload.status !== 'ok') continue
      invariant(typeof block.payload.call === 'string', 'invalid_tool_result')
      const callBlock = await view.requireBlock(blockId(block.payload.call))
      const call = decodeMessage(callBlock.payload)
      if (call.role !== 'tool_call' || call.tool !== 'sys_read' || !Array.isArray(block.payload.parts) || block.payload.parts.length !== 1) continue
      const part = block.payload.parts[0]
      if (!isRecord(part) || part.kind !== 'block' || typeof part.block !== 'string') continue
      const target = await view.requireBlock(blockId(part.block))
      if (target.type === BLOB) await hydrate(target, false)
    }
    return media
  }
}
