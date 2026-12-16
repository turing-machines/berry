import type {JournalPage, SessionFilter} from '../../runtime/history/store.ts'
import {queryParameters} from './query-parameters.ts'
import {bindingHashBytes} from './session-meta.ts'

export function expireSessionQuery(postgres: boolean) {
  const p = (i: number) => postgres ? '$' + i : '?'
  return `INSERT INTO expired_sessions(runtime,journal,scope)
    SELECT runtime,journal,scope FROM sessions
    WHERE (runtime,kind,journal)=(${p(1)},${p(2)},${p(3)})
      AND revision=${p(4)} AND scope IS NOT DISTINCT FROM ${p(5)}${postgres ? ' FOR UPDATE' : ''}`
}

export function catalogQuery(runtime: string, filter: SessionFilter, limit: number, postgres = false) {
  const {values, bind} = queryParameters(postgres)
  const time = filter.sort === 'updated'
    ? (postgres ? 'coalesce(updated_at,created_at,-1)' : 'activity_time')
    : 'created_at'
  const conditions = [
    'runtime=' + bind(runtime),
    "kind='session'",
    'scope=' + bind(filter.scope),
    'created_at IS NOT NULL',
  ]
  if (filter.bindings) {
    if (filter.bindings.length === 0) return {sql: 'SELECT 1 WHERE false', values}
    const hashes = filter.bindings.map(b => bind(bindingHashBytes(b)))
    conditions.push(`binding_hash IN (${hashes.join(',')})`)
  }
  if (filter.idPrefix !== undefined) {
    conditions.push(postgres
      ? 'starts_with(journal,' + bind(filter.idPrefix) + ')'
      : 'journal GLOB ' + bind(filter.idPrefix.replace(/[[*?]/g, '[$&]') + '*'))
  }
  if (filter.status !== undefined) conditions.push('status=' + bind(filter.status))
  if (filter.since !== undefined) conditions.push('created_at>=' + bind(filter.since))
  if (filter.after) conditions.push(`(${time},journal)<(${bind(filter.after.time)},${bind(filter.after.id)})`)
  const sql = `SELECT journal,created_at,updated_at,status,revision,generation,binding,title
    FROM sessions WHERE ${conditions.join(' AND ')}
    ORDER BY ${time} DESC,journal DESC LIMIT ${bind(limit + 1)}`
  return {sql, values}
}

function decodeBinding(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw) return undefined
  try {
    const parsed = JSON.parse(raw)
    return typeof parsed === 'string' && parsed ? parsed : raw
  } catch {return raw}
}

export function catalogPage(rows: readonly Record<string, unknown>[], limit: number): JournalPage {
  return {
    items: rows.slice(0, limit).map(row => {
      const binding = decodeBinding(row.binding)
      return {
        id: String(row.journal),
        createdAt: Number(row.created_at),
        updatedAt: row.updated_at === null ? null : Number(row.updated_at),
        status: String(row.status),
        revision: Number(row.revision),
        generation: Number(row.generation),
        ...(binding !== undefined && {binding}),
        ...(typeof row.title === 'string' && row.title ? {title: row.title} : {}),
      }
    }),
    more: rows.length > limit,
  }
}
