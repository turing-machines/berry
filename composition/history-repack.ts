import {DatabaseSync} from 'node:sqlite'
import {createReadStream, existsSync} from 'node:fs'
import {link, mkdtemp, rm, stat} from 'node:fs/promises'
import {createHash} from 'node:crypto'
import {dirname, join, resolve} from 'node:path'
import {SqliteStore} from '../adapters/stores/sqlite.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {History} from '../machine/history/history.ts'
import {createRecord} from '../machine/history/record.ts'
import type {Commit} from '../machine/history/store.ts'
import {address, encode, parse, EncodedValue, type Json} from '../machine/memory/value.ts'
import {isReference, reference, references} from '../machine/memory/reference.ts'
import {hasKeys, isObject} from '../utils/object.ts'

// The History layouts this conversion reads: schema 1 and journal layout 2.
export const repackedLayouts: readonly number[] = [1, 2]

// Explicit offline conversion, never imported by the runtime. The source is a
// read-only pinned snapshot; publication creates a separate verified file and
// refuses replacement. Desktop delivery retains ownership of installation.
export async function repackHistory(source: string, output: string) {
  source = resolve(source); output = resolve(output)
  if (source === output || existsSync(output)) throw new Error('Repacking requires a new output file')
  if (existsSync(source + '.reset')) throw new Error('Source has a pending History replacement')
  const directory = await mkdtemp(join(dirname(output), '.berry-repack-')), candidate = join(directory, 'machine.sqlite')
  let guard: DatabaseSync | undefined, original: DatabaseSync | undefined, target: SqliteStore | undefined
  let checked: History | undefined
  try {
    if (existsSync(source + '.lock')) {
      guard = new DatabaseSync(source + '.lock', {readOnly: true, allowExtension: false})
      guard.exec('PRAGMA busy_timeout=0; BEGIN')
      guard.prepare('SELECT name FROM sqlite_schema').all()
    }
    original = new DatabaseSync(source, {readOnly: true, allowExtension: false})
    original.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN')
    const layout = original.prepare('PRAGMA user_version').get()!.user_version
    if (original.prepare('PRAGMA application_id').get()!.application_id !== 0x42455259 || !repackedLayouts.includes(Number(layout)))
      throw new Error('Expected a Berry schema-1 or layout-2 History snapshot')
    const integrity = original.prepare('PRAGMA quick_check').all()
    if (integrity.length !== 1 || integrity[0]!.quick_check !== 'ok') throw new Error('Corrupt source History')
    target = new SqliteStore(candidate)
    const values = new Set<string>(), blocks = new Set<string>()
    let previous: string | null = null, sequence: number | undefined, generation = 0, machineId = '', commits = 0, logicalBytes = 0
    if (layout === 2) {
      // Layout 2 kept each record's pages beside a checksummed envelope. Copy
      // every verified record; layout 3 storage re-verifies each page.
      const pagesOf = original.prepare('SELECT ref, value FROM blocks WHERE sequence = ? ORDER BY ref')
      for (const row of original.prepare('SELECT sequence, record FROM commits ORDER BY sequence').iterate()) {
        if (typeof row.sequence !== 'number' || typeof row.record !== 'string') throw new Error('Invalid source record')
        const value = parse(row.record)
        if (!isObject(value) || !hasKeys(value, ['checksum', 'commit', 'hash', 'values']) || encode(value) !== row.record) throw new Error('Invalid source envelope')
        const {checksum, ...envelope} = value, pages: Record<string, Json> = {}
        for (const page of pagesOf.iterate(row.sequence)) pages[page.ref as string] = parse(page.value as string)
        const record = {...envelope, blocks: pages}
        if (address(record) !== checksum) throw new Error('Corrupt source record')
        const commit = envelope.commit as unknown as Commit
        if (commits === 0) {generation = commit.sequence; target.initialize([{sequence: commit.sequence, record: encode(record)}])}
        else target.append(commit.sequence, encode(record))
        for (const [ref, stored] of Object.entries(envelope.values as Record<string, {bytes: number}>)) {values.add(ref); logicalBytes += stored.bytes}
        for (const ref of Object.keys(pages)) blocks.add(ref)
        values.add(envelope.hash as string)
        machineId = commit.machineId; previous = envelope.hash as string; sequence = commit.sequence + 1; commits++
      }
    }
    const read = original.prepare('SELECT record FROM commits WHERE sequence = ?')
    if (layout === 1) for (const row of original.prepare('SELECT sequence, length(CAST(record AS BLOB)) AS bytes FROM commits ORDER BY sequence').iterate()) {
      if (typeof row.sequence !== 'number' || typeof row.bytes !== 'number' || row.bytes > 256 * 1024 * 1024)
        throw new Error('Source record exceeds the offline conversion allowance')
      const text = read.get(row.sequence)!.record
      if (typeof text !== 'string') throw new Error('Invalid source record')
      const value = parse(text)
      if (!isObject(value) || !hasKeys(value, ['commit', 'hash', 'values']) || !isObject(value.values)
        || !isObject(value.commit) || encode(value) !== text) throw new Error('Invalid source envelope')
      const commit = value.commit as unknown as Commit, items = value.values
      if (!hasKeys(commit, ['events', 'machineId', 'previous', 'sequence', 'values', 'version']) || commit.version !== 1
        || !Number.isSafeInteger(commit.sequence) || commit.sequence < 0 || commit.sequence !== row.sequence
        || sequence !== undefined && commit.sequence !== sequence
        || typeof commit.machineId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(commit.machineId)
        || commits > 0 && commit.machineId !== machineId || !Array.isArray(commit.events) || !Array.isArray(commit.values)
        || commit.values.some(ref => !isReference(ref)) || address(commit) !== value.hash
        || (previous === null ? commit.previous !== null : !isReference(commit.previous) || commit.previous.$ref !== previous)
        || encode(commit.values) !== encode(Object.keys(items).sort().map(reference))
        || (commits === 0 ? commit.events.length !== 0 || commit.values.length !== 0 : commit.events.length === 0))
        throw new Error('Invalid source commit or chain')
      const added = new Set(Object.keys(items))
      for (const [ref, item] of Object.entries(items)) {
        if (values.has(ref) || address(item) !== ref) throw new Error('Invalid original immutable value')
        logicalBytes += Buffer.byteLength(encode(item))
      }
      for (const item of [...Object.values(items), commit as unknown as Json]) for (const ref of references(item))
        if (!values.has(ref) && !added.has(ref)) throw new Error('Unresolved original content reference')
      const packed = createRecord(commit, Object.fromEntries(Object.entries(items).map(([ref, value]) => [ref, new EncodedValue(value)])),
        ref => blocks.has(ref)), record = encode(packed)
      if (commits === 0) {generation = commit.sequence; target.initialize([{sequence: commit.sequence, record}])}
      else target.append(commit.sequence, record)
      for (const ref of added) values.add(ref)
      for (const ref of Object.keys(packed.blocks)) blocks.add(ref)
      values.add(packed.hash)
      machineId = commit.machineId; previous = packed.hash; sequence = commit.sequence + 1; commits++
    }
    if (!commits || sequence === undefined) throw new Error('Source History is empty')
    target.close(); target = undefined
    checked = await History.open(new FileStore(candidate, {readOnly: true}), () => {throw new Error('Converted identity is missing')})
    if (checked.machineId !== machineId || checked.generation !== generation || checked.revision !== sequence
      || address(checked.at(sequence - 1)) !== previous) throw new Error('Converted History differs from the source')
    // Verify every logical value through the new reader without retaining all
    // expanded snapshots. The original SHA is the exact-content witness.
    for (const ref of values) if (address(await checked.value(ref)) !== ref) throw new Error('Converted value changed')
    await checked.close(); checked = undefined
    const hash = createHash('sha256')
    for await (const bytes of createReadStream(candidate)) hash.update(bytes)
    const report = {source, output, machineId, generation, revision: sequence, head: previous,
      commits, values: values.size, blocks: blocks.size, logicalBytes, bytes: (await stat(candidate)).size, sha256: hash.digest('hex')}
    await link(candidate, output) // atomic, same filesystem, fails if another owner has published
    return report
  } finally {
    await checked?.close()
    target?.close(); original?.close(); guard?.close()
    await rm(directory, {recursive: true, force: true})
  }
}
