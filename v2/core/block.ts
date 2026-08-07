import { canonicalBytes, copyBytes, digest, isRecord, json, type Bytes, type JsonValue, MAX_BLOCK_BYTES } from './codec.ts'
import { invariant } from './fault.ts'

declare const opaque: unique symbol
export type Opaque<T, Name extends string> = T & { readonly [opaque]: Name }

export type BlockId = Opaque<string, 'BlockId'>
export type BlobId = Opaque<string, 'BlobId'>
export type RefName = Opaque<string, 'RefName'>
export type HeadName = Opaque<string, 'HeadName'>
export type ToolName = Opaque<string, 'ToolName'>
export type BindingKey = Opaque<string, 'BindingKey'>
export type BlockType = Opaque<string, 'BlockType'>
export type ProcessId = Opaque<string, 'ProcessId'>

export type Provenance = Readonly<{
  kind: string
  data: JsonValue
}>

export type Block = Readonly<{
  id: BlockId
  type: BlockType
  payload: JsonValue
  provenance: Provenance
  parents: readonly BlockId[]
}>

export type BlockInput = Readonly<{
  type: BlockType
  payload: JsonValue
  provenance: Provenance
  primary?: BlockId
  attachments?: readonly BlockId[]
  references?: readonly BlockId[]
}>

export type BlobRecord = Readonly<{
  blob: BlobId
  mediaType: string
  size: number
}>

const BLOCK_ID = /^block:v1:[0-9a-f]{64}$/
const BLOB_ID = /^blob:v1:[0-9a-f]{64}$/
const NAME_MAX_BYTES = 512

export const MESSAGE = blockType('message')
export const BLOB = blockType('blob')
export const PROCESS = blockType('process')

export function blockId(value: string): BlockId {
  invariant(BLOCK_ID.test(value), 'invalid_block_id')
  return value as BlockId
}

export function blobId(value: string): BlobId {
  invariant(BLOB_ID.test(value), 'invalid_blob_id')
  return value as BlobId
}

export function refName(value: string): RefName {
  return name(value, 'invalid_ref_name') as RefName
}

export function headName(value: string): HeadName {
  return name(value, 'invalid_head_name') as HeadName
}

export function toolName(value: string): ToolName {
  return name(value, 'invalid_tool_name') as ToolName
}

export function bindingKey(value: string): BindingKey {
  return name(value, 'invalid_binding_key') as BindingKey
}

export function blockType(value: string): BlockType {
  return name(value, 'invalid_block_type') as BlockType
}

export function provenance(kind: string, data: JsonValue = {}): Provenance {
  return Object.freeze({ kind: name(kind, 'invalid_provenance_kind'), data: json(data) })
}

export function createBlock(input: BlockInput): Block {
  const payload = json(input.payload)
  const source = provenance(input.provenance.kind, input.provenance.data)
  const parents = collectParents(input.primary, input.attachments, input.references)
  const body = blockBody(input.type, payload, source, parents)
  invariant(canonicalBytes(body).byteLength <= MAX_BLOCK_BYTES, 'block_too_large')
  const id = `block:v1:${digest('berry.block', canonicalBytes(body))}` as BlockId
  return Object.freeze({ id, type: input.type, payload, provenance: source, parents })
}

export function verifyBlock(value: Block): Block {
  blockId(value.id)
  blockType(value.type)
  const copy = createBlock({
    type: value.type,
    payload: value.payload,
    provenance: value.provenance,
    ...(value.parents[0] === undefined ? {} : { primary: value.parents[0] }),
    attachments: value.parents.slice(1),
  })
  invariant(copy.id === value.id, 'block_hash_mismatch')
  invariant(new Set(value.parents).size === value.parents.length, 'duplicate_parent')
  return copy
}

export function decodeBlock(value: unknown): Block {
  invariant(isRecord(value), 'invalid_block')
  const keys = Object.keys(value).sort()
  invariant(keys.length === 5 && keys.every((key, index) => key === ['id', 'parents', 'payload', 'provenance', 'type'][index]), 'invalid_block')
  invariant(typeof value.id === 'string' && typeof value.type === 'string', 'invalid_block')
  invariant(Array.isArray(value.parents) && value.parents.every((parent) => typeof parent === 'string'), 'invalid_block_parents')
  invariant(isRecord(value.provenance) && typeof value.provenance.kind === 'string' && Object.hasOwn(value.provenance, 'data'), 'invalid_provenance')
  invariant(Object.keys(value.provenance).every((key) => key === 'kind' || key === 'data'), 'invalid_provenance')
  const candidate = {
    id: blockId(value.id),
    type: blockType(value.type),
    payload: json(value.payload),
    provenance: provenance(value.provenance.kind, json(value.provenance.data)),
    parents: Object.freeze(value.parents.map((parent) => blockId(parent as string))),
  }
  return verifyBlock(candidate)
}

export function createBlobId(source: Bytes): BlobId {
  const bytes = copyBytes(source)
  return `blob:v1:${digest('berry.blob', bytes)}` as BlobId
}

export function createBlobBlock(id: BlobId, mediaType: string, size: number, source: Provenance): Block {
  blobId(id)
  invariant(typeof mediaType === 'string' && mediaType.length > 0 && mediaType === mediaType.trim(), 'invalid_media_type')
  invariant(Number.isSafeInteger(size) && size >= 0, 'invalid_blob_size')
  return createBlock({
    type: BLOB,
    payload: { blob: id, mediaType, size },
    provenance: source,
  })
}

export function decodeBlobRecord(value: unknown): BlobRecord {
  invariant(isRecord(value), 'invalid_blob_record')
  const keys = Object.keys(value).sort()
  invariant(keys.length === 3 && keys.every((key, index) => key === ['blob', 'mediaType', 'size'][index]), 'invalid_blob_record')
  invariant(typeof value.blob === 'string' && typeof value.mediaType === 'string', 'invalid_blob_record')
  invariant(value.mediaType.length > 0 && value.mediaType === value.mediaType.trim(), 'invalid_media_type')
  invariant(typeof value.size === 'number' && Number.isSafeInteger(value.size) && value.size >= 0, 'invalid_blob_size')
  return Object.freeze({ blob: blobId(value.blob), mediaType: value.mediaType, size: value.size })
}

export function collectParents(
  primary?: BlockId,
  attachments: readonly BlockId[] = [],
  references: readonly BlockId[] = [],
): readonly BlockId[] {
  const result: BlockId[] = []
  const seen = new Set<BlockId>()
  for (const id of primary === undefined ? [...attachments, ...references] : [primary, ...attachments, ...references]) {
    blockId(id)
    if (seen.has(id)) continue
    seen.add(id)
    result.push(id)
  }
  return Object.freeze(result)
}

function blockBody(type: BlockType, payload: JsonValue, source: Provenance, parents: readonly BlockId[]): JsonValue {
  return {
    version: 1,
    type,
    payload,
    provenance: { kind: source.kind, data: source.data },
    parents,
  }
}

function name(value: string, code: string): string {
  invariant(typeof value === 'string', code)
  invariant(value.length > 0 && value === value.trim(), code)
  invariant(!value.includes('\0') && Buffer.byteLength(value) <= NAME_MAX_BYTES, code)
  return value
}
