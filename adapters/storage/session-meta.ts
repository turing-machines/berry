import {createHash} from 'node:crypto'
import {linkParent} from './journal-query.ts'
import {queryParameters, statements, type Queries, type Row} from './query-parameters.ts'
import {advanceJournal} from './acceptance.ts'
import {CommitRefused, frameCustody, frameDelegation, type Commit, type Frame, type SessionMetaUpdate} from '../../runtime/history/store.ts'

export function bindingHashBytes(binding: string): Uint8Array {
  return createHash('sha256').update(JSON.stringify(binding)).digest()
}

export type ResolvedSessionMeta = Readonly<{
  scope?: string | null
  binding?: string | null
  bindingHash?: Uint8Array | null
  title?: string | null
  status?: string | null
  custody?: string | null
  wakeAt?: number | null
  createdAt?: number
  updatedAt?: number | null
}>

// Merge explicit Session metadata with primary/session frames so direct History
// writes (without a live Session wrapper) still populate the sessions catalog.
export function resolveSessionMeta(
  explicit: SessionMetaUpdate | undefined,
  frames: readonly Frame[],
): ResolvedSessionMeta {
  const sessionFrame = frames.find(f => f.entity === 'session')
  const primaryCall = frames.find(f => {
    if (f.entity !== 'call') return false
    const v = f.content.value
    return v !== null && typeof v === 'object' && 'parent' in v && v.parent === null
  })
  const out: {-readonly [K in keyof ResolvedSessionMeta]: ResolvedSessionMeta[K]} = {}

  if (sessionFrame) {
    const delegation = frameDelegation(sessionFrame)
    if (delegation.scope !== undefined) out.scope = delegation.scope
    out.custody = frameCustody(sessionFrame)
    out.wakeAt = sessionFrame.status === 'suspended' ? sessionFrame.deadline : null
    const body = sessionFrame.content.value
    if (body !== null && typeof body === 'object' && 'title' in body && typeof body.title === 'string') {
      out.title = body.title
    }
  }
  if (primaryCall) {
    const body = primaryCall.content.value as Record<string, unknown>
    if (typeof body.createdAt === 'number' && Number.isSafeInteger(body.createdAt) && body.createdAt >= 0) {
      out.createdAt = body.createdAt
    }
    if (typeof body.binding === 'string' && body.binding) {
      out.binding = body.binding
      out.bindingHash = bindingHashBytes(body.binding)
    }
    if (primaryCall.status !== null) out.status = primaryCall.status
  }

  if (explicit) {
    if (explicit.scope !== undefined) out.scope = explicit.scope
    if (explicit.binding !== undefined) {
      out.binding = explicit.binding
      out.bindingHash = explicit.binding ? bindingHashBytes(explicit.binding) : null
    }
    if (explicit.title !== undefined) out.title = explicit.title
    if (explicit.status !== undefined) out.status = explicit.status
    if (explicit.custody !== undefined) out.custody = explicit.custody
    if (explicit.wakeAt !== undefined) out.wakeAt = explicit.wakeAt
    if (explicit.createdAt !== undefined) out.createdAt = explicit.createdAt
    if (explicit.updatedAt !== undefined) out.updatedAt = explicit.updatedAt
  }
  if (out.wakeAt === Number.MAX_SAFE_INTEGER) out.wakeAt = null
  return out
}

// Identity and the parent cut are fixed on insertion. Later writes change
// the head and only the catalog fields present in the accepted transition.
export function* writeHead(postgres: boolean, commit: Pick<Commit, 'runtime' | 'journal' | 'request' | 'expected' | 'generation' | 'claim' | 'base' | 'session' | 'frames'>, current: Row | undefined,
  digest: Uint8Array, input: Uint8Array | null): Queries<{sid: number; revision: number; at: number | null}> {
  const {revision, generation} = advanceJournal(commit, Number(current?.revision ?? 0), Number(current?.generation ?? 0))
  const meta = resolveSessionMeta(commit.session, commit.frames)
  const {request} = commit
  const binding = meta.binding == null ? meta.binding : JSON.stringify(meta.binding)
  if (!current) {
    const sql = statements(postgres)
    let parent: number | null = null
    if (commit.base) {
      const [source] = yield linkParent(postgres, commit.runtime, meta.scope, commit.base)
      if (!source) throw new CommitRefused('Branch source is unavailable')
      parent = Number(source.sid)
    }
    const [row] = yield sql`INSERT INTO sessions(
        runtime,kind,journal,revision,generation,scope,binding_hash,binding,title,status,custody,wake_at,created_at,updated_at,
        last_request,last_digest,last_input,recorded_from,base_sid)
      VALUES (${commit.runtime},${commit.journal.kind},${commit.journal.id},${revision},${generation},
        ${meta.scope ?? null},${meta.bindingHash ?? null},${binding ?? null},${meta.title ?? null},${meta.status ?? null},
        ${meta.custody ?? null},${meta.wakeAt ?? null},${meta.createdAt ?? null},${meta.updatedAt ?? null},
        ${request},${digest},${input},${revision},${parent}) RETURNING sid`
    return {sid: Number(row!.sid), revision, at: meta.updatedAt ?? null}
  }
  const sid = Number(current.sid)
  const {values, bind} = queryParameters(postgres)
  const fields = {revision, generation, last_request: request, last_digest: digest, last_input: input,
    scope: meta.scope, binding, binding_hash: meta.bindingHash, title: meta.title, status: meta.status,
    custody: meta.custody, wake_at: meta.wakeAt, created_at: meta.createdAt}
  const sets = Object.entries(fields).flatMap(([key, value]) => value === undefined ? [] : [key + '=' + bind(value)])
  if (meta.updatedAt !== undefined) {
    const latest = postgres ? 'greatest' : 'max'
    sets.push(meta.updatedAt === null ? 'updated_at=NULL' :
      `updated_at=${latest}(coalesce(created_at,0),coalesce(updated_at,0),${bind(meta.updatedAt)}${postgres ? '::bigint' : ''})`)
  }
  yield {sql: `UPDATE sessions SET ${sets.join(',')} WHERE sid=${bind(sid)}`, values}
  return {sid, revision, at: meta.updatedAt ?? null}
}
