import {hasKeys, isObject} from '../../utils/object.ts'
import {utf8Length} from '../../utils/utf8.ts'
import {address, encode, parse, type Json} from '../memory/value.ts'
import {reference} from '../memory/reference.ts'
import {packDocument, validateStoredValue, validateBlock, documentLinks, type StoredValue} from '../memory/document.ts'
import {closure} from '../memory/closure.ts'
import type {Memory} from '../memory/memory.ts'
import type {Commit} from './store.ts'
import type {EncodedValue} from '../memory/value.ts'

export type StoredRecord = Readonly<{commit: Commit; hash: string; values: Readonly<Record<string, StoredValue>>;
  blocks: Readonly<Record<string, Json>>}>
// A page's links and canonical size, derived once when the page is written.
export type PageLinks = ReturnType<typeof validateBlock>
// What opening a History needs from one commit: its envelope and the links of
// the pages it introduced. Page bodies stay in storage until a value is read,
// where each is verified against its content address.
export type JournalEntry = Readonly<{record: Omit<StoredRecord, 'blocks'>; blocks: ReadonlyMap<string, PageLinks>}>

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
  return {commit, hash: address(commit), values, blocks}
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

export function readRecord(text: string): StoredRecord {
  const {record, pages} = readIndexedRecord(text)
  return {...record, blocks: pages}
}

// A complete record verifies every page it carries against its address.
export function readIndexedRecord(text: string): JournalEntry & Readonly<{pages: Readonly<Record<string, Json>>}> {
  const parsed = parse(text)
  if (!isObject(parsed) || !hasKeys(parsed, ['blocks', 'commit', 'hash', 'values']) || !isObject(parsed.blocks)) throw new Error('Invalid history record')
  const {blocks: pages, ...record} = parsed as StoredRecord
  const blocks = new Map<string, PageLinks>()
  for (const [ref, value] of Object.entries(pages)) blocks.set(ref, validateBlock(ref, value))
  return {record: readEnvelope(record), blocks, pages}
}

// Links of pages this process just encoded; no address check is needed.
export function pageIndex(blocks: Readonly<Record<string, Json>>): ReadonlyMap<string, PageLinks> {
  return new Map(Object.entries(blocks).map(([ref, block]) => [ref, {...documentLinks(block), bytes: utf8Length(encode(block))}]))
}

// Storage keeps a record as its envelope and each introduced page's body and
// links. A write verifies every page; the parts are canonical encodings.
export function journalParts(text: string): Readonly<{commit: Commit; envelope: string; pages: readonly Readonly<{ref: string; body: string; links: PageLinks}>[]}> {
  const {record, blocks, pages} = readIndexedRecord(text)
  return {commit: record.commit, envelope: encode(record), pages: [...blocks].map(([ref, links]) => ({ref, body: encode(pages[ref]!), links}))}
}

// The journal's opening form: an envelope with each introduced page's links.
export function journalEntry(envelope: string, pages: readonly Readonly<{ref: string; links: string}>[]): string {
  if (!envelope.startsWith('{"commit":')) throw new Error('Invalid journal envelope')
  // Canonical encoding orders "blocks" before "commit", so the entry is the
  // concatenation of the stored canonical parts.
  return '{"blocks":{' + pages.map(page => JSON.stringify(page.ref) + ':' + page.links).join(',') + '},' + envelope.slice(1)
}

export function pageLinks(links: PageLinks): string {
  return encode({blocks: links.blocks, bytes: links.bytes, values: links.values})
}

export function readJournalEntry(text: string): JournalEntry {
  const parsed = parse(text)
  if (!isObject(parsed) || !hasKeys(parsed, ['blocks', 'commit', 'hash', 'values']) || !isObject(parsed.blocks)) throw new Error('Invalid journal entry')
  const {blocks: pages, ...record} = parsed as unknown as {blocks: Readonly<Record<string, Json>>} & Omit<StoredRecord, 'blocks'>
  const blocks = new Map<string, PageLinks>()
  for (const [ref, value] of Object.entries(pages)) {
    reference(ref)
    if (!isObject(value) || !hasKeys(value, ['blocks', 'bytes', 'values']) || !Array.isArray(value.blocks) || !Array.isArray(value.values)
      || !Number.isSafeInteger(value.bytes) || (value.bytes as number) < 1 || (value.bytes as number) > 32768) throw new Error('Invalid journal page links')
    for (const link of [...value.blocks, ...value.values]) reference(link as string)
    blocks.set(ref, value as unknown as PageLinks)
  }
  return {record: readEnvelope(record), blocks}
}

function readEnvelope(record: Omit<StoredRecord, 'blocks'>): Omit<StoredRecord, 'blocks'> {
  if (!isObject(record.commit) || typeof record.hash !== 'string' || !isObject(record.values)) throw new Error('Invalid history envelope')
  for (const [ref, value] of Object.entries(record.values)) {
    reference(ref)
    validateStoredValue(value)
  }
  return record
}
