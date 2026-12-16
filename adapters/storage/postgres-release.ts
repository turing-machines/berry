import {releaseSegments} from './release-segments.ts'
import type {PoolClient} from 'pg'
import {CommitRefused, type Scope} from '../../runtime/history/store.ts'
import {collectPostgresBlobs} from './postgres-content.ts'
import {coordinates, executeQueries, expiredSession} from './postgres-commit.ts'
import {expireSessionQuery} from './session-query.ts'

const expireSession = expireSessionQuery(true)

export async function releasePostgres(db: PoolClient, scope: Scope, expected: number, owner: string | null): Promise<void> {
  if (scope.journal.kind !== 'session') throw new CommitRefused('Only session history can expire')
  const keys = coordinates(scope)
  const expired = await db.query(expireSession, [...keys, expected, owner])
  if (!expired.rowCount) {
    if ((await expiredSession(db, keys))?.scope === owner) return
    throw new CommitRefused('Journal revision conflict or session scope mismatch')
  }
  const [session] = (await db.query<{sid: string}>('SELECT sid FROM sessions WHERE (runtime,kind,journal)=($1,$2,$3)', keys)).rows
  if (!session) return
  await db.query('CREATE TEMP TABLE discarded(id bigint PRIMARY KEY) ON COMMIT DROP')
  await executeQueries(db, releaseSegments(true, Number(session.sid)))
  await collectPostgresBlobs(db)
}

export async function erasePostgresRuntime(db: PoolClient, runtime: string): Promise<void> {
  await db.query('SELECT sid FROM sessions WHERE runtime=$1 ORDER BY kind,journal FOR UPDATE', [runtime])
  await db.query(`CREATE TEMP TABLE discarded ON COMMIT DROP AS
    SELECT sb.blob_id AS id FROM session_blobs sb JOIN sessions s USING(sid) WHERE s.runtime=$1
    UNION SELECT e.blob_id AS id FROM entities e JOIN sessions s USING(sid) WHERE s.runtime=$1 AND e.blob_id IS NOT NULL
    UNION SELECT ev.blob_id AS id FROM events ev JOIN sessions s USING(sid) WHERE s.runtime=$1 AND ev.blob_id IS NOT NULL
    UNION SELECT blob_id AS id FROM state WHERE runtime=$1 AND blob_id IS NOT NULL`, [runtime])
  await db.query('DELETE FROM state WHERE runtime=$1', [runtime])
  await db.query('DELETE FROM namespaces WHERE runtime=$1', [runtime])
  await db.query('DELETE FROM expired_sessions WHERE runtime=$1', [runtime])
  await db.query('DELETE FROM sessions WHERE runtime=$1', [runtime])
  await db.query('DELETE FROM uploads u WHERE u.staged_by=$1 AND NOT EXISTS (SELECT FROM file_assets a WHERE a.handle=u.handle)', [runtime])
  await collectPostgresBlobs(db)
}
