import {hasKeys, isObject} from '../../utils/object.ts'
import {address, digest, encode, parse, EncodedValue, type Json} from '../memory/value.ts'
import {reference} from '../memory/reference.ts'
import {packDocument, validateStoredValue, validateBlock, documentLinks, type StoredValue} from '../memory/document.ts'
import {closure} from '../memory/closure.ts'
import type {Memory} from '../memory/memory.ts'
import type {Commit} from './store.ts'

export type StoredRecord = Readonly<{commit: Commit; hash: string; values: Readonly<Record<string, StoredValue>>;
  blocks: Readonly<Record<string, Json>>; checksum: string}>

// Logical value addresses identify exact caller JSON. Physical pages share its
// unchanged structure. Both mappings and newly introduced pages are admitted in
// one record; no second mutable database or post-acknowledgment packing job.
export function createRecord(commit: Commit, values: Readonly<Record<string, EncodedValue>>, hasBlock: (ref: string) => boolean): StoredRecord {
  const blocks: Record<string, Json> = Object.create(null)
  const stored: Record<string, StoredValue> = Object.create(null)
  for (const [ref, value] of Object.entries(values)) {
    if (ref !== value.ref) throw new Error('Prepared value differs from its recorded address')
    stored[ref] = packDocument(value, (ref, block) => {if (!hasBlock(ref)) blocks[ref] = block})
  }
  return packedRecord(commit, stored, blocks)
}

export function packedRecord(commit: Commit, values: Readonly<Record<string, StoredValue>>, blocks: Readonly<Record<string, Json>>): StoredRecord {
  const payload = {commit, hash: address(commit), values, blocks}
  return {...payload, checksum: digest(encode(payload))}
}

// Imported content is already admitted by Memory. Transfer its stored pages
// without expanding and re-encoding every historical snapshot in one array.
export function retainedRecord(commit: Commit, refs: readonly string[], memory: Memory, hasBlock: (ref: string) => boolean): StoredRecord {
  const values: Record<string, StoredValue> = Object.create(null), blocks: Record<string, Json> = Object.create(null)
  const has = (ref: string) => hasBlock(ref) || Object.hasOwn(blocks, ref)
  for (const ref of refs) {
    const stored = values[ref] = memory.stored(ref)
    for (const block of closure(stored.root.$ref, ref => has(ref) ? [] : documentLinks(memory.block(ref)).blocks))
      if (!has(block)) blocks[block] = memory.block(block)
  }
  return packedRecord(commit, values, blocks)
}

export function readRecord(text: string): StoredRecord {return readIndexedRecord(text).record}

// Validation derives each page's links and canonical size. History indexes
// that one result instead of decoding every page again while opening.
export function readIndexedRecord(text: string): Readonly<{record: StoredRecord; blocks: ReadonlyMap<string, ReturnType<typeof validateBlock>>}> {
  const parsed = parse(text)
  if (!isObject(parsed) || !hasKeys(parsed, ['blocks', 'checksum', 'commit', 'hash', 'values'])
    || typeof parsed.checksum !== 'string' || !isObject(parsed.blocks) || !isObject(parsed.values)) throw new Error('Invalid history envelope')
  const {checksum, ...payload} = parsed
  if (encode(parsed) !== text) throw new Error('Invalid history envelope')
  if (digest(encode(payload)) !== checksum) throw new Error('Corrupt history record')
  for (const [ref, value] of Object.entries(parsed.values)) {
    reference(ref)
    validateStoredValue(value)
  }
  const blocks = new Map<string, ReturnType<typeof validateBlock>>()
  for (const [ref, value] of Object.entries(parsed.blocks)) blocks.set(ref, validateBlock(ref, value))
  return {record: parsed as StoredRecord, blocks}
}
