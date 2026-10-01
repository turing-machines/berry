const MAX_IDENTIFIER = 512
const IDENTIFIER = /^[A-Za-z0-9._:/-]{1,512}$/
const MACHINE = /^[A-Za-z0-9._:-]{1,256}$/
const ROOT = /^sha256:[a-f0-9]{64}$/
const INSTANCE = /^[A-Za-z0-9._:-]{1,256}\/execution\/\d{1,15}$/

export type Presentation = 'main' | 'window'

export type Destination = Readonly<{
  machineId: string
  generation?: number
  presentation?: Presentation
} & ({
  kind: 'instance'
  instanceId: string
} | {
  kind: 'agent'
  selectionId: string
  action: 'open' | 'new'
} | {
  kind: 'prepared'
  root: string
  entry: string
})>

const identifier = (value: unknown, name: string, pattern = IDENTIFIER): string => {
  if (typeof value !== 'string' || value.length > MAX_IDENTIFIER || !pattern.test(value)
    || value.includes('..') || value.includes('?') || value.includes('#')) throw new Error(`Invalid destination ${name}`)
  return value
}

const machine = (value: unknown): string => identifier(value, 'machine', MACHINE)
const generation = (value: string | null): number | undefined => {
  if (value === null) return undefined
  if (!/^\d{1,15}$/.test(value)) throw new Error('Invalid destination generation')
  const number = Number(value)
  if (!Number.isSafeInteger(number)) throw new Error('Invalid destination generation')
  return number
}
const presentation = (value: string | null): Presentation | undefined => {
  if (value === null) return undefined
  if (value !== 'main' && value !== 'window') throw new Error('Invalid destination presentation')
  return value
}
const withCommon = (destination: Destination): string => {
  const query = new URLSearchParams({ machine: destination.machineId })
  if (destination.generation !== undefined) query.set('generation', String(destination.generation))
  if (destination.presentation !== undefined) query.set('presentation', destination.presentation)
  return query.toString()
}

export function validateDestination(value: Destination): Destination {
  const machineId = machine(value.machineId)
  const common = value.generation === undefined ? {} : Number.isSafeInteger(value.generation) && value.generation >= 0
    ? { generation: value.generation } : (() => { throw new Error('Invalid destination generation') })()
  const placement = value.presentation === undefined ? {} : { presentation: presentation(value.presentation)! }
  if (value.kind === 'instance') return Object.freeze({ kind: value.kind, machineId, instanceId: identifier(value.instanceId, 'instance', INSTANCE), ...common, ...placement })
  if (value.kind === 'agent') return Object.freeze({ kind: value.kind, machineId, selectionId: identifier(value.selectionId, 'selection'), action: value.action === 'open' || value.action === 'new' ? value.action : (() => { throw new Error('Invalid destination action') })(), ...common, ...placement })
  if (value.kind === 'prepared') return Object.freeze({ kind: value.kind, machineId, root: identifier(value.root, 'root', ROOT), entry: identifier(value.entry, 'entry'), ...common, ...placement })
  throw new Error('Unknown destination kind')
}

export function encodeDestination(value: Destination, transport: 'berry' | { origin: string } = 'berry'): string {
  const destination = validateDestination(value)
  const identity = destination.kind === 'instance' ? destination.instanceId
    : destination.kind === 'agent' ? destination.selectionId : destination.entry
  const path = `/open/${destination.kind}/${encodeURIComponent(identity)}`
  const query = withCommon(destination)
  if (destination.kind === 'agent') {
    const suffix = new URLSearchParams(query)
    suffix.set('action', destination.action)
    return transport === 'berry' ? `berry://open/agent/${encodeURIComponent(identity)}?${suffix}` : `${new URL(transport.origin).origin}${path}?${suffix}`
  }
  if (destination.kind === 'prepared') {
    const params = new URLSearchParams(query)
    params.set('root', destination.root)
    params.set('entry', destination.entry)
    const url = transport === 'berry' ? new URL(`berry://open/prepared/${encodeURIComponent(destination.entry)}`)
      : new URL(path, transport.origin)
    url.search = params.toString()
    return url.toString()
  }
  const url = transport === 'berry' ? new URL(`berry://open/${destination.kind}/${encodeURIComponent(identity)}`) : new URL(path, transport.origin)
  url.search = query
  return url.toString()
}

export function parseDestination(raw: string, options?: Readonly<{ origin?: string }>): Destination {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 4096) throw new Error('Invalid destination link')
  let url: URL
  try { url = new URL(raw) } catch { throw new Error('Invalid destination link') }
  if (url.protocol !== 'berry:' && url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Unsupported destination link')
  if (options?.origin !== undefined && url.protocol !== 'berry:' && url.origin !== new URL(options.origin).origin) throw new Error('Destination origin is not trusted')
  if (url.protocol === 'berry:' && url.hostname !== 'open') throw new Error('Invalid destination link')
  const parts = url.pathname.split('/').filter(Boolean)
  const kind = url.protocol === 'berry:' ? parts[0] : parts[1]
  const encodedIdentity = url.protocol === 'berry:' ? parts[1] : parts[2]
  if (url.protocol === 'berry:' ? parts.length !== 2 : parts.length !== 3 || parts[0] !== 'open'
    || typeof kind !== 'string' || typeof encodedIdentity !== 'string') throw new Error('Invalid destination path')
  let identity: string
  try { identity = decodeURIComponent(encodedIdentity!) } catch { throw new Error('Invalid destination identity') }
  const machineId = machine(url.searchParams.get('machine'))
  const common = {
    machineId,
    ...(generation(url.searchParams.get('generation')) === undefined ? {} : { generation: generation(url.searchParams.get('generation'))! }),
    ...(presentation(url.searchParams.get('presentation')) === undefined ? {} : { presentation: presentation(url.searchParams.get('presentation'))! }),
  }
  if (kind === 'instance') return validateDestination({ kind, ...common, instanceId: identity })
  if (kind === 'agent') return validateDestination({ kind, ...common, selectionId: identity, action: url.searchParams.get('action') === 'new' ? 'new' : url.searchParams.get('action') === 'open' ? 'open' : (() => { throw new Error('Invalid destination action') })() })
  if (kind === 'prepared') {
    const root = url.searchParams.get('root')
    const entry = url.searchParams.get('entry')
    if (root === null || entry === null) throw new Error('Prepared destination is incomplete')
    return validateDestination({ kind, ...common, root, entry })
  }
  throw new Error('Unsupported destination kind')
}
