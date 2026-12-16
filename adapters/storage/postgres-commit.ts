import type {PoolClient} from 'pg'
import type {Commit, StoreLimits} from '../../runtime/history/store.ts'
import type {Receipt} from '../../runtime/history/receipt.ts'
import {prepareCommit, writeJournal} from './commit.ts'
import type {Queries} from './query-parameters.ts'
import type {PostgresFiles} from './postgres-files.ts'
import {collectPostgresBlobs} from './postgres-content.ts'

export function coordinates(scope: Pick<Commit, 'runtime' | 'journal'>): string[] {
  return [scope.runtime, scope.journal.kind, scope.journal.id]
}

export async function expiredSession(db: PoolClient, scope: string[]) {
  if (scope[1] !== 'session') return
  return (await db.query<{scope: string | null}>('SELECT scope FROM expired_sessions WHERE runtime=$1 AND journal=$2', [scope[0], scope[2]])).rows[0]
}

export async function executeQueries<T>(db: PoolClient, queries: Queries<T>): Promise<T> {
  let step = queries.next()
  while (!step.done) {
    const {sql, values} = step.value
    step = queries.next((await db.query<Record<string, unknown>>(sql, values)).rows)
  }
  return step.value
}

export async function commitPostgres(db: PoolClient, proposal: Commit, limits: StoreLimits, files: PostgresFiles): Promise<Receipt> {
  const commit = prepareCommit(proposal, limits)
  const {receipt, blobs, discarded} = await executeQueries(db, writeJournal(true, commit, limits.valueBytes))
  if (blobs) await files.publish(db, commit, blobs)
  if (discarded?.length) await collectPostgresBlobs(db, discarded)
  return receipt
}
