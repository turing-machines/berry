import {queryParameters, type Queries} from './query-parameters.ts'

const versions = ['session_blobs', 'entities', 'events', 'state'] as const

// Remove the session's private suffix, then walk back only while a predecessor
// has lost its last reader. A sibling may still need a shorter prefix. A
// writer must hold the row lock before computing the last reachable revision.
export function* releaseSegments(postgres: boolean, start: number): Queries<void> {
  const key = postgres ? '$1' : '?'
  let sid = start
  for (;;) {
    const [row] = yield {sql: `SELECT base_sid,kind FROM sessions WHERE sid=${key}${postgres ? ' FOR UPDATE' : ''}`, values: [sid]}
    if (!row || sid !== start && row.kind !== 'prefix') return
    const [children] = yield {sql: `SELECT max(recorded_from)-1 AS tip FROM sessions WHERE base_sid=${key}`, values: [sid]}
    const tip = Number(children?.tip ?? 0)
    const {values, bind} = queryParameters(postgres)
    const discarded = versions.map(table => `SELECT blob_id FROM ${table} WHERE sid=${bind(sid)} AND revision>${bind(tip)} AND blob_id IS NOT NULL`)
    yield {sql: `INSERT INTO discarded(id) ${discarded.join(' UNION ')} ON CONFLICT DO NOTHING`, values}
    if (!tip) {
      yield {sql: `DELETE FROM sessions WHERE sid=${key}`, values: [sid]}
      if (row.base_sid == null) return
      sid = Number(row.base_sid)
      continue
    }
    const second = postgres ? '$2' : '?'
    for (const table of versions) yield {
      sql: `DELETE FROM ${table} WHERE sid=${key} AND revision>${second}`, values: [sid,tip],
    }
    yield {sql: `DELETE FROM receipts WHERE sid=${key}`, values: [sid]}
    yield {sql: `UPDATE sessions SET kind='prefix',scope=NULL,revision=${key},status=NULL,custody=NULL,wake_at=NULL,
      title=NULL,binding=NULL,binding_hash=NULL,last_request=NULL,last_digest=NULL,last_input=NULL WHERE sid=${second}`, values: [tip,sid]}
    return
  }
}
