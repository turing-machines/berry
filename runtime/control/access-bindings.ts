import {listSessions, readEntries, readSession, readValue, searchEntries} from './access.ts'
import {SessionAuthority} from './session/authority.ts'
import type {SearchQuery} from './history-search.ts'
import type {SessionCatalog} from './session-catalog.ts'
import {Thread} from './thread.ts'
import {accessOperations} from './access-operations.ts'
import type {SessionQuery} from './session-page.ts'
import type {HistoryQuery} from './history-page.ts'
import type {ContentQuery} from './history-entry.ts'
import type {BindingDefinition} from '../linking/binding.ts'
import type {Value} from '../memory/value.ts'
import type {Reference} from '../memory/reference.ts'
import {refusalValue} from './outcome.ts'

type Grant = (operation: string) => boolean
export type AccessPolicy = Grant | {forEntry(root: string, signal: AbortSignal): Promise<Grant>}

// Keep the same authority for the effect and its acknowledgement. The host
// may need its retained installation record to identify an older entry.
export function accessBindings(catalog: SessionCatalog, policy: AccessPolicy): readonly BindingDefinition[] {
  return accessOperations.map(({requirement, ...operation}) => {
    const authorize = async (root: string, signal: AbortSignal) => {
      const granted = typeof policy === 'function' ? policy : await policy.forEntry(root, signal)
      const check = () => {
        signal.throwIfAborted()
        if (!granted(operation.id)) throw new Error(operation.id === 'content_retain' ? 'Content retention grant has been withdrawn' : 'Observation grant has been withdrawn')
      }
      check()
      return check
    }
    return {...operation, ...(operation.id === 'content_retain' && {authorize}), body: requirement.value, executor: {
      ...(operation.id !== 'content_retain' && {observation: true as const}),
      ...(operation.id === searchEntries.tool && !catalog.searchable && {validate() {throw new Error('History search requires a supplied implementation')}}),
      async execute(ctx) {
        try {
          if (operation.id === 'content_retain') return {status: 'completed', value: await ctx.content.retain((ctx.input as {value: Value}).value)}
          const {root, imports} = ctx.callerGrant!.linkage
          const check = await authorize(root, ctx.signal)
          let value: Value
          switch (operation.id) {
            case listSessions.tool: {
              const query = ctx.input as SessionQuery
              const bindings = query.bindings?.map(name => Object.hasOwn(imports, name) ? imports[name]! : name)
              value = await catalog.list(SessionAuthority.scope(ctx.scope), bindings ? {...query, bindings: [...new Set(bindings)]} : query, ctx.signal)
              break
            }
            case readSession.tool: {
              const session = (ctx.input as {sessionId?: string}).sessionId ?? ctx.sessionId
              const scope = session === ctx.sessionId ? null : SessionAuthority.scope(ctx.scope)
              const observed = await catalog.read(scope, session, ctx.signal, 'model')
              value = {...observed, thread: Thread.primaryId(observed.id)}
              break
            }
            case readEntries.tool: {
              const {sessionId, ...page} = ctx.input as HistoryQuery
              value = await catalog.history(SessionAuthority.scope(ctx.scope), sessionId, page, ctx.signal)
              break
            }
            case searchEntries.tool: {
              const scope = SessionAuthority.scope(ctx.scope), query = ctx.input as SearchQuery
              value = await catalog.search(scope, query, ctx.signal)
              break
            }
            case readValue.tool:
              value = await catalog.content(SessionAuthority.scope(ctx.scope), ctx.input as ContentQuery, ctx.signal)
              break
            case 'content_read':
              value = await ctx.content.resolve((ctx.input as {operand: Reference}).operand.$ref)
              break
            default: throw new Error('Unknown access operation: ' + (operation satisfies never))
          }
          check()
          return {status: 'completed', value}
        } catch (error) {return {status: 'failed', value: refusalValue(error)}}
      },
    }}
  })
}
