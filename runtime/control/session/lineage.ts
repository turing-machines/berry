import type {Linkage, RetainedLinkage} from '../../linking/linkage.ts'
import {executionAddress} from '../call/id.ts'
import type {CallRecord} from '../call/record.ts'
import {mapWait} from '../call/suspension.ts'
import {SessionRefused} from '../session-refused.ts'

// An opaque continuation may hold a handle issued by an ancestor. Resolve
// only addresses the issuer had allocated at the cut. User data is never
// scanned or rewritten. Public attachment APIs always require current IDs.
export class ExecutionLineage {
  readonly #sources = new Map<string, {calls: number; threads: number}>()

  constructor(segments: readonly {source: string; calls: number; threads: number}[] = []) {
    let calls = 0, threads = 0
    for (let i = segments.length - 1; i >= 0; i--) {
      const segment = segments[i]!
      if (this.#sources.has(segment.source)) throw new Error('Repeated execution segment')
      calls = Math.max(calls, segment.calls)
      threads = Math.max(threads, segment.threads)
      this.#sources.set(segment.source, {calls, threads})
    }
  }

  destination(session: string) {
    if (!this.#sources.size || this.#sources.size === 1 && this.#sources.has(session)) return (id: string) => id
    return (id: string) => {
      const address = executionAddress(id)
      const source = address && this.#sources.get(address.session)
      if (!address || address.session === session || !source || address.sequence > (address.kind === 'call' ? source.calls : source.threads)) return id
      return localFrameId(address.session, id, session)
    }
  }
}

export function localFrameId(source: string, key: string, id: string) {
  if (key !== source && !key.startsWith(source + '/')) throw new Error('Invalid execution segment address')
  return id + key.slice(source.length)
}

// Traverse import edges by name. A path is authority only if its old target
// maps uniquely and its new target has also been granted by the current host.
export function bindingProjection(target: Linkage | RetainedLinkage) {
  const maps = new Map<RetainedLinkage, ReturnType<typeof mapBindings>>()
  function mapBindings(graph: RetainedLinkage) {
    const mapping = new Map<string, string>([[graph.root, target.root]])
    const ambiguous = new Set<string>()
    for (const [before, after] of mapping) {
      const current = target.bindings.get(after)!
      for (const [name, id] of Object.entries(graph.bindings.get(before)!.imports)) {
        const replacement = current.imports[name]
        if (!replacement) continue
        if (!mapping.has(id)) mapping.set(id, replacement)
        else if (mapping.get(id) !== replacement) ambiguous.add(id)
      }
    }
    for (const id of ambiguous) {
      for (const next of Object.values(graph.bindings.get(id)!.imports)) ambiguous.add(next)
    }
    const pick = (id: string) => {
      if (ambiguous.has(id)) SessionRefused.fork('The selected entry no longer identifies a unique binding for ' + id)
      return mapping.get(id)
    }
    return {
      target(id: string) {
        const next = pick(id)
        if (!next) SessionRefused.fork('The selected entry no longer imports ' + id)
        return next
      },
      restrict(ids: readonly string[], grant?: readonly string[]) {
        const allowed = grant && new Set(grant)
        return ids.flatMap(id => {
          const next = pick(id)
          return next && (!allowed || allowed.has(next)) ? [next] : []
        })
      },
    }
  }
  return (graph: RetainedLinkage) => {
    let pick = maps.get(graph)
    if (!pick) {pick = mapBindings(graph); maps.set(graph, pick)}
    return pick
  }
}

export function projectRecord<P, R>(record: CallRecord<P,R>, pick: ReturnType<ReturnType<typeof bindingProjection>>,
  move: (id: string) => string, grant: readonly string[], deadline: number, shift: (time: number) => number): CallRecord<P,R> {
  const {linkage: _, access, suspension, ...fields} = record
  return {
    ...fields, parent: record.parent && move(record.parent), id: move(record.id), thread: move(record.thread),
    binding: pick.target(record.binding), deadline,
    ...(record.issuer && {issuer: move(record.issuer)}),
    access: {...access,
      ...(access.deadline !== undefined && {deadline}),
      ...(access.permissions && {permissions: pick.restrict(access.permissions, grant)}),
      ...(access.deny && {deny: pick.restrict(access.deny)}),
      ...(access.fork && {fork: {...access.fork, call: move(access.fork.call)}})},
    ...(record.retry && {retry: {...record.retry, at: shift(record.retry.at)}}),
    suspension: suspension && {...suspension, wait: mapWait(suspension.wait, move, shift)},
    ...(record.outcome && {retainsResource: false, release: 'released'}),
  }
}
