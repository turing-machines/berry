import {hasKeys, isObject} from '../../utils/object.ts'
import {address, digest, encode, parse, type Json} from '../memory/value.ts'
import {reference} from '../memory/reference.ts'
import {packDocument, validateStoredValue, validateBlock, type StoredValue} from '../memory/document.ts'
import type {Commit} from './store.ts'

export type StoredRecord = Readonly<{commit: Commit; hash: string; values: Readonly<Record<string, StoredValue>>;
  blocks: Readonly<Record<string, Json>>; checksum: string}>

// Logical value addresses identify exact caller JSON. Physical pages share its
// unchanged structure. Both mappings and newly introduced pages are admitted in
// one record; no second mutable database or post-acknowledgment packing job.
export function createRecord(commit: Commit, values: Readonly<Record<string, Json>>, hasBlock: (ref: string) => boolean): StoredRecord {
  const blocks: Record<string, Json> = Object.create(null)
  const stored: Record<string, StoredValue> = Object.create(null)
  for (const [ref, value] of Object.entries(values)) stored[ref] = packDocument(value, (ref, block) => {if (!hasBlock(ref)) blocks[ref] = block})
  return packedRecord(commit, stored, blocks)
}

export function packedRecord(commit: Commit, values: Readonly<Record<string, StoredValue>>, blocks: Readonly<Record<string, Json>>): StoredRecord {
  const payload = {commit, hash: address(commit), values, blocks}
  return {...payload, checksum: digest(encode(payload))}
}

export function readRecord(text: string): StoredRecord {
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
  for (const [ref, value] of Object.entries(parsed.blocks)) {
    validateBlock(ref, value)
  }
  return parsed as StoredRecord
}
