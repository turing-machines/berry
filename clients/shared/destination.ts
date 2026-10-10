/** A portable address, never credentials or permission to create new work. */
export type Destination = Readonly<{
  machineId: string
  generation: number
} & ({kind: 'instance'; id: string} | {kind: 'agent'; id: string} | {kind: 'execution'; id: string})>

export type Placement = 'main' | 'independent'
export type PresentationResult = Readonly<
  {status: 'presented' | 'reused'; placement: Placement}
  | {status: 'unsupported' | 'interaction-required' | 'cancelled'}
  | {status: 'failed'; message: string}
>

export function destination(value: unknown): Destination {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid destination')
  const item = value as Record<string, unknown>
  if (Object.keys(item).sort().join(',') !== 'generation,id,kind,machineId'
    || typeof item.machineId !== 'string' || !/^[A-Za-z0-9._:-]{1,256}$/.test(item.machineId)
    || !Number.isSafeInteger(item.generation) || Number(item.generation) < 0
    || !['instance', 'agent', 'execution'].includes(String(item.kind))
    || typeof item.id !== 'string' || !/^[A-Za-z0-9._:/-]{1,512}$/.test(item.id)) throw new Error('Invalid destination')
  return Object.freeze({kind: item.kind, id: item.id, machineId: item.machineId, generation: item.generation}) as Destination
}

export function destinationURL(value: Destination, origin?: string): string {
  const item = destination(value)
  const url = origin === undefined ? new URL(`berry://open/${item.kind}`) : new URL(`/open/${item.kind}`, origin)
  if (origin !== undefined && !['http:', 'https:'].includes(url.protocol)) throw new Error('Invalid client origin')
  url.search = new URLSearchParams({machine: item.machineId, generation: String(item.generation), id: item.id}).toString()
  return url.href
}

export function parseDestination(raw: string, origin?: string): Destination {
  if (typeof raw !== 'string' || raw.length > 4096) throw new Error('Invalid destination link')
  const url = new URL(raw)
  if (url.username || url.password || url.hash || url.port && url.protocol === 'berry:') throw new Error('Invalid destination link')
  const native = url.protocol === 'berry:' && url.hostname === 'open'
  if (!native && (!origin || url.origin !== new URL(origin).origin || !['http:', 'https:'].includes(url.protocol))) {
    throw new Error('Untrusted destination link')
  }
  const match = (native ? /^\/(instance|agent|execution)$/ : /^\/open\/(instance|agent|execution)$/).exec(url.pathname)
  if (!match || [...url.searchParams.keys()].sort().join(',') !== 'generation,id,machine'
    || !/^(0|[1-9]\d{0,15})$/.test(url.searchParams.get('generation') ?? '')) throw new Error('Invalid destination link')
  return destination({kind: match[1], id: url.searchParams.get('id'), machineId: url.searchParams.get('machine'), generation: Number(url.searchParams.get('generation'))})
}
