import type {WakeCursor, WakePage} from '../../runtime/history/store.ts'
import {queryParameters} from './query-parameters.ts'

export function wakeQuery(runtime: string, at: number, after: WakeCursor | null, limit: number, postgres = false) {
  const {values, bind} = queryParameters(postgres)
  const sql = `SELECT journal, wake_at AS deadline, revision, generation FROM sessions
    WHERE runtime=${bind(runtime)} AND kind='session' AND custody IS NULL AND wake_at IS NOT NULL
    AND (wake_at,journal)>(${bind(after?.deadline ?? -1)},${bind(after?.session ?? '')})
    AND wake_at<=${bind(at)} ORDER BY wake_at,journal LIMIT ${bind(limit)}`
  return {sql, values}
}

export function wakePage(rows: readonly Record<string, unknown>[], runtime: string, at: number, limit: number): WakePage {
  const entries = rows.map(row => ({
    session: String(row.journal), deadline: Number(row.deadline),
    revision: Number(row.revision), generation: Number(row.generation),
  }))
  const last = entries.at(-1)
  return {entries, next: last && entries.length === limit ? {runtime, at, deadline: last.deadline, session: last.session} : null}
}
