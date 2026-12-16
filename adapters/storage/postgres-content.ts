import type {PoolClient} from 'pg'

export async function collectPostgresBlobs(db: PoolClient, blobIds?: number[]): Promise<void> {
  if (blobIds && !blobIds.length) return
  const candidates = blobIds ? 'unnest($1::bigint[]) AS d(id)' : 'pg_temp.discarded AS d'
  const params = blobIds ? [blobIds] : []
  await db.query(`SELECT count(*) FROM (SELECT b.id FROM blobs b JOIN ${candidates} USING(id) ORDER BY b.id FOR UPDATE OF b) locked`, params)
  const digests = `SELECT DISTINCT f.digest FROM file_roots f JOIN ${candidates} ON f.blob_id=d.id`
  const files = (await db.query('SELECT 1 FROM (' + digests + ') files LIMIT 1', params)).rowCount
  if (files) {
    await db.query('CREATE TEMP TABLE assets_to_check ON COMMIT DROP AS ' + digests, params)
    await db.query('SELECT count(*) FROM (SELECT a.digest FROM file_assets a JOIN pg_temp.assets_to_check USING(digest) ORDER BY a.digest FOR UPDATE OF a) locked')
  }
  await db.query(`DELETE FROM blobs b USING ${candidates} WHERE b.id=d.id
    AND NOT EXISTS (SELECT FROM session_blobs sb WHERE sb.blob_id=b.id)
    AND NOT EXISTS (SELECT FROM entities e WHERE e.blob_id=b.id)
    AND NOT EXISTS (SELECT FROM events ev WHERE ev.blob_id=b.id)
    AND NOT EXISTS (SELECT FROM state s WHERE s.blob_id=b.id)`, params)
  if (files) await db.query(`WITH discarded AS (
    DELETE FROM file_assets a USING pg_temp.assets_to_check d WHERE a.digest=d.digest
    AND NOT EXISTS (SELECT FROM file_roots f WHERE f.digest=a.digest) RETURNING a.handle
  ) DELETE FROM uploads u USING discarded WHERE u.handle=discarded.handle`)
}
