import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {guardWorkload} from './workload.ts'
import {SQLiteStore} from '../adapters/storage/sqlite.ts'
import {catalogQuery} from '../adapters/storage/session-query.ts'
import {History} from '../runtime/history/history.ts'
import {ResidentSessions} from '../runtime/control/resident-sessions.ts'
import type {Session} from '../runtime/control/session/session.ts'
import {SessionCatalog} from '../runtime/control/session-catalog.ts'

await guardWorkload()
const total = Number(process.argv[2] ?? 1000000)
if (!Number.isSafeInteger(total) || total < 100 || total > 1000000) throw new Error('Use a row count between 100 and 1000000')
const directory = await mkdtemp(join(tmpdir(), 'berry-catalog-')), file = join(directory, 'catalog.sqlite')
const limits = {entries: 128, valueBytes: 32768, pending: 8, timeoutMs: 15000}
const scope = 'owner'
try {
  const empty = await SQLiteStore.open(file, limits)
  await empty.close()
  const db = new DatabaseSync(file)
  try {
    db.exec('BEGIN')
    const insert = db.prepare(`INSERT INTO sessions(runtime,kind,journal,revision,generation,scope,status,created_at,updated_at)
      VALUES ('bench','session',?,1,1,?,?,?,?)`)
    for (let i = 0; i < total; i++) {
      const id = String(i)
      insert.run(id, scope, i === 3 ? 'failed' : 'completed', i, i)
    }
    db.exec('COMMIT')
    for (const sort of ['created', 'updated'] as const) {
      const {sql, values} = catalogQuery('bench', {scope, sort, after: {time: 4, id: '4'}}, 25)
      const plan = db.prepare('EXPLAIN QUERY PLAN ' + sql).all(...values).map(row => String(row.detail)).join('\n')
      const index = sort === 'created' ? 'sessions_created' : 'sessions_updated'
      assert.ok(plan.includes('INDEX ' + index + ' '), plan)
      assert.doesNotMatch(plan, /SCAN |TEMP B-TREE/)
    }
  } finally {db.close()}
  const store = await SQLiteStore.open(file, {...limits, readOnly: true})
  try {
    const resident = new ResidentSessions(), id = 'newest'
    resident.add({id, access: {scope}, primaryCall: {binding: 'entry'}, createdAt: total, updatedAt: total, status: 'running', persist: false,
      summary: {id, status: 'running', createdAt: total, updatedAt: total, persist: false, generation: 0, revision: 1}} as Session)
    const catalog = new SessionCatalog('bench', 'generation', new History('bench', store, limits), resident)
    const signal = AbortSignal.timeout(60000)
    for (const sort of ['created', 'updated'] as const) for (const status of [undefined, 'failed']) {
      const timings: number[] = []
      for (let i = 0; i < 101; i++) {
        const start = performance.now()
        const page = await catalog.list('owner', {sort, ...(status && {status})}, signal)
        const elapsed = performance.now() - start
        assert.equal(page.items[0]?.id, status ? '3' : id)
        assert.equal(page.items.length, status ? 1 : 25)
        if (i) timings.push(elapsed)
      }
      timings.sort((a, b) => a - b)
      console.log(JSON.stringify({stored: total, sort, status: status ?? 'all', samples: timings.length, p50ms: timings[49], p95ms: timings[94]}))
    }
  } finally {await store.close()}
} finally {await rm(directory, {recursive: true, force: true})}
