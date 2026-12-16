import {createHash} from 'node:crypto'
import type {PoolClient} from 'pg'
import {inventoryQueries} from './journal-query.ts'
import {bytesToDigest, decodeJsonBlob} from './blob-codec.ts'
import {storedContent} from './acceptance.ts'

export async function postgresInventory(db: PoolClient, runtime: string, valueBytes: number) {
  const refuse = async (sql: string, reason: string) => {
    if ((await db.query(sql, [runtime])).rowCount) throw new Error(reason)
  }
  const queries = inventoryQueries(true)
  for (const [sql, reason] of queries.checks) await refuse(sql, reason)
  await refuse(`SELECT 1 FROM uploads WHERE staged_by=$1 LIMIT 1`, 'Unfinished file upload remains in released storage')

  const blobs = await db.query<{sha256: Buffer; codec: number; raw_bytes: number; data: Buffer}>(`
    SELECT DISTINCT b.sha256, b.codec, b.raw_bytes, b.data FROM blobs b
    WHERE b.id IN (
      SELECT sb.blob_id FROM session_blobs sb JOIN sessions s USING(sid) WHERE s.runtime=$1
      UNION SELECT e.blob_id FROM entities e JOIN sessions s USING(sid) WHERE s.runtime=$1 AND e.blob_id IS NOT NULL
      UNION SELECT ev.blob_id FROM events ev JOIN sessions s USING(sid) WHERE s.runtime=$1 AND ev.blob_id IS NOT NULL
      UNION SELECT st.blob_id FROM state st WHERE st.runtime=$1 AND st.blob_id IS NOT NULL
    )`, [runtime])
  const hash = createHash('sha256')
  for (const row of blobs.rows) {
    const ref = bytesToDigest(row.sha256)
    const json = decodeJsonBlob(Number(row.codec), row.data, Number(row.raw_bytes), valueBytes)
    storedContent(ref, json, valueBytes)
    hash.update(row.sha256)
  }
  const [counts] = (await db.query<{journals: string; records: string}>(
    queries.counts, [runtime])).rows
  return {journals: Number(counts!.journals), records: Number(counts!.records), snapshot: 'sha256:' + hash.digest('hex')}
}
