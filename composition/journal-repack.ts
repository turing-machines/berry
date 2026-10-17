import {DatabaseSync} from 'node:sqlite'
import {existsSync, readdirSync, renameSync, rmSync, openSync, closeSync, fsyncSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {address, encode, parse, type Json} from '../machine/memory/value.ts'
import {validateBlock} from '../machine/memory/document.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import {journalSchema, journalVersion} from '../adapters/stores/sqlite-records.ts'

const sharedJournal = 0x42455253

// Explicit offline conversion of a pool's shared journals from layout 2, never
// imported by the runtime and run only while no pool holds the files. Each
// shard is rewritten into a new file, verified, and published by rename; the
// original stays beside it as <shard>.layout2.
export function repackJournals(root: string) {
  const directory = join(resolve(root), '.journals'), report: {shard: string; namespaces: number; commits: number; pages: number}[] = []
  for (const name of readdirSync(directory).filter(name => /^\d+\.sqlite$/.test(name)).sort()) {
    const path = join(directory, name), candidate = path + '.layout3-new', retired = path + '.layout2'
    if (existsSync(candidate) || existsSync(retired)) throw new Error('A previous conversion of ' + name + ' needs inspection')
    for (const suffix of ['-wal', '-shm']) if (existsSync(path + suffix)) throw new Error(name + ' has an unfinished write-ahead log; let its pool close it first')
    const original = new DatabaseSync(path, {readOnly: true, allowExtension: false})
    try {
      original.exec('PRAGMA busy_timeout=0; BEGIN')
      const id = original.prepare('PRAGMA application_id').get()!.application_id, version = original.prepare('PRAGMA user_version').get()!.user_version
      if (id !== sharedJournal) throw new Error(name + ' is not a shared Berry journal')
      if (version === journalVersion) {original.exec('COMMIT'); continue}
      if (version !== 2) throw new Error(name + ' has an unsupported layout')
      // A shard holds every hosted machine's History: only its owner reads it.
      closeSync(openSync(candidate, 'wx', 0o600))
      const target = new DatabaseSync(candidate, {allowExtension: false})
      let commits = 0, pages = 0
      const namespaces = new Set<string>()
      try {
        target.exec('PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE;' + journalSchema(true))
        const commit = target.prepare('INSERT INTO commits(namespace, sequence, envelope) VALUES (?, ?, ?)')
        const block = target.prepare('INSERT INTO blocks(namespace, sequence, ref, bytes, linked_blocks, linked_values, body) VALUES (?, ?, ?, ?, ?, ?, ?)')
        const pagesOf = original.prepare('SELECT ref, value FROM blocks WHERE namespace = ? AND sequence = ? ORDER BY ref')
        for (const row of original.prepare('SELECT namespace, sequence, record FROM commits ORDER BY namespace, sequence').iterate()) {
          const namespace = row.namespace as string, sequence = row.sequence as number, value = parse(row.record as string)
          if (!isObject(value) || !hasKeys(value, ['checksum', 'commit', 'hash', 'values'])) throw new Error('Invalid layout 2 record')
          const {checksum, ...envelope} = value, bodies: Record<string, Json> = {}
          for (const page of pagesOf.iterate(namespace, sequence)) bodies[page.ref as string] = parse(page.value as string)
          if (address({...envelope, blocks: bodies}) !== checksum) throw new Error('Corrupt layout 2 record in ' + namespace + ' at ' + sequence)
          commit.run(namespace, sequence, encode(envelope))
          for (const [ref, body] of Object.entries(bodies)) {
            const links = validateBlock(ref, body)
            block.run(namespace, sequence, Buffer.from(ref.slice(7), 'hex'), links.bytes,
              links.blocks.length ? encode(links.blocks) : null, links.values.length ? encode(links.values) : null, encode(body))
            pages++
          }
          namespaces.add(namespace); commits++
        }
        for (const row of original.prepare('SELECT namespace, key, head, value FROM checkpoints').iterate())
          target.prepare('INSERT INTO checkpoints(namespace, key, head, value) VALUES (?, ?, ?, ?)').run(row.namespace as string, row.key as string, row.head as string, row.value as string)
        target.exec(`PRAGMA application_id=${sharedJournal}; PRAGMA user_version=${journalVersion}; COMMIT`)
        if (Number(target.prepare('SELECT count(*) AS n FROM commits').get()!.n) !== commits
          || Number(original.prepare('SELECT count(*) AS n FROM blocks').get()!.n) !== pages) throw new Error('Converted ' + name + ' differs from its source')
      } catch (error) {target.close(); rmSync(candidate, {force: true}); throw error}
      target.close()
      original.exec('COMMIT')
      report.push({shard: name, namespaces: namespaces.size, commits, pages})
    } finally {original.close()}
    renameSync(path, retired)
    renameSync(candidate, path)
    const descriptor = openSync(directory, 'r')
    try {fsyncSync(descriptor)} finally {closeSync(descriptor)}
  }
  return report
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(JSON.stringify(repackJournals(process.argv[2] ?? '.')))
