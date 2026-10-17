/** A portable address, never credentials or permission to create new work.
 * Besides what opens in a view, it names a message of a thread and a file of
 * a workspace, as the sources of what a person quotes or attaches. */
export type Destination = Readonly<{
  machineId: string
  generation: number
} & ({kind: 'thread'; id: string} | {kind: 'agent'; id: string} | {kind: 'execution'; id: string}
  | {kind: 'message'; thread: string; id: string} | {kind: 'file'; resource: string; id: string})>

export type Placement = 'main' | 'independent'
export type PresentationResult = Readonly<
  {status: 'presented' | 'reused'; placement: Placement}
  | {status: 'unsupported' | 'interaction-required' | 'cancelled'}
  | {status: 'failed'; message: string}
>

const kinds = ['thread', 'agent', 'execution', 'message', 'file'] as const
// The field naming what holds the addressed item, for the kinds held by another.
const holders = {message: 'thread', file: 'resource'} as const
const holderOf = (kind: string) => Object.hasOwn(holders, kind) ? holders[kind as keyof typeof holders] : undefined
const identity = (value: unknown) => typeof value === 'string' && /^[A-Za-z0-9._:/-]{1,512}$/.test(value)
// A workspace file is named by its path in the workspace, whatever its characters.
const path = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[\x00-\x1f\x7f]/.test(value)

export function destination(value: unknown): Destination {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid destination')
  const item = value as Record<string, unknown>, kind = String(item.kind), holder = holderOf(kind)
  if (!kinds.includes(kind as typeof kinds[number])
    || Object.keys(item).sort().join(',') !== ['generation', 'id', 'kind', 'machineId', ...holder ? [holder] : []].sort().join(',')
    || typeof item.machineId !== 'string' || !/^[A-Za-z0-9._:-]{1,256}$/.test(item.machineId)
    || !Number.isSafeInteger(item.generation) || Number(item.generation) < 0
    || !(kind === 'file' ? path(item.id) : identity(item.id)) || holder && !identity(item[holder])) throw new Error('Invalid destination')
  return Object.freeze({kind, id: item.id, machineId: item.machineId, generation: item.generation, ...holder ? {[holder]: item[holder]} : {}}) as Destination
}

export function destinationURL(value: Destination, origin?: string): string {
  const item = destination(value)
  const url = origin === undefined ? new URL(`berry://open/${item.kind}`) : new URL(`/open/${item.kind}`, origin)
  if (origin !== undefined && !['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid client origin')
  url.search = new URLSearchParams({machine: item.machineId, generation: String(item.generation),
    ...item.kind === 'message' ? {thread: item.thread} : item.kind === 'file' ? {resource: item.resource} : {}, id: item.id}).toString()
  return url.href
}

export function parseDestination(raw: string, origin?: string): Destination {
  if (typeof raw !== 'string' || raw.length > 8192) throw new Error('Invalid destination link')
  const url = new URL(raw)
  if (url.username || url.password || url.hash || url.port && url.protocol === 'berry:') throw new Error('Invalid destination link')
  const native = url.protocol === 'berry:' && url.hostname === 'open'
  if (!native && (!origin || url.origin !== new URL(origin).origin || !['http:', 'https:'].includes(url.protocol))) {
    throw new Error('Untrusted destination link')
  }
  const match = (native ? /^\/(thread|agent|execution|message|file)$/ : /^\/open\/(thread|agent|execution|message|file)$/).exec(url.pathname)
  const holder = match ? holderOf(match[1]!) : undefined
  if (!match || [...url.searchParams.keys()].sort().join(',') !== ['generation', 'id', 'machine', ...holder ? [holder] : []].sort().join(',')
    || !/^(0|[1-9]\d{0,15})$/.test(url.searchParams.get('generation') ?? '')) throw new Error('Invalid destination link')
  return destination({kind: match[1], id: url.searchParams.get('id'), machineId: url.searchParams.get('machine'), generation: Number(url.searchParams.get('generation')),
    ...holder ? {[holder]: url.searchParams.get(holder)} : {}})
}
