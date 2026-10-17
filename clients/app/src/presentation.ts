import type {Instance} from '../../shared/api.ts'
import type {InterfaceOffer, ServiceView} from '../../../server/presentation.ts'
import type {InstalledComponentView} from '../../../machine/ui/components.ts'
import type {ReferenceStatus} from './ui/reference-status.ts'

// Selections retain identity and admitted semantics, never mutable availability
// or display metadata. A replacement with the same name cannot inherit a view.
export type OfferReference = Pick<InterfaceOffer, 'root' | 'name' | 'instanceId' | 'target' | 'scope' | 'format'> & Readonly<{selectionId?: string}>
export function offerReference(offer: InterfaceOffer): OfferReference {
  const {root, name, instanceId, target, scope, format} = offer
  return {root, name, format, ...(instanceId === undefined ? {} : {instanceId}),
    ...(target === undefined ? {} : {target}), ...(scope === undefined ? {} : {scope}),
    ...(offer.selection ? {selectionId: offer.selection.id} : {})}
}
export function resolveOffer(items: readonly InterfaceOffer[], selected: OfferReference): InterfaceOffer | undefined {
  return items.find(item => item.root === selected.root && item.name === selected.name && item.instanceId === selected.instanceId
    && item.target === selected.target && item.scope === selected.scope && item.format === selected.format
    && item.selection?.id === selected.selectionId)
}
export type ComponentViewReference = Pick<InstalledComponentView, 'owner' | 'id' | 'revision' | 'profile' | 'resource'>
export function componentViewReference({owner, id, revision, profile, resource}: InstalledComponentView): ComponentViewReference {
  return {owner, id, revision, profile, resource}
}
export function resolveComponentView(items: readonly InstalledComponentView[], selected: ComponentViewReference): InstalledComponentView | undefined {
  return items.find(item => item.owner === selected.owner && item.id === selected.id && item.revision === selected.revision
    && item.profile === selected.profile && item.resource === selected.resource)
}

export function formatUnavailable(format: string, formats: readonly string[]): string | undefined {
  if (!formats.includes(format)) return 'This client does not support this interface format.'
}
export const localInterfaceReason = 'This interface is hosted on the machine device. Open Berry on that device to use it.'

// UIHost's current document profiles use isolated machine-loopback Site origins.
// Input questions use native controls over the authenticated resource API.
export function publicationUnavailable(format: string, formats: readonly string[], sameHost: boolean): string | undefined {
  return formatUnavailable(format, formats) ?? (format !== 'input' && !sameHost ? localInterfaceReason : undefined)
}
export function offerUnavailable(offer: InterfaceOffer, formats: readonly string[], sameHost: boolean): string | undefined {
  if (!offer.available) return offer.reason ?? 'This interface is unavailable.'
  if (offer.scope === 'instance' && !offer.instanceId) return 'Open an agent instance to use this interface.'
  return publicationUnavailable(offer.format, formats, sameHost)
}

export function siteUnavailable(address: string, sameHost: boolean): string | undefined {
  let url: URL
  try {url = new URL(address)} catch {return 'This interface has an invalid address.'}
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return 'This interface has an invalid address.'
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  const loopback = host === 'localhost' || host.endsWith('.localhost') || /^127\./.test(host) || host === '[::1]'
    || /^\[::ffff:7f[0-9a-f]{2}:[0-9a-f]+\]$/.test(host)
  if (host === '0.0.0.0' || host === '[::]') return 'This interface needs a reachable address.'
  if (loopback && !sameHost) return localInterfaceReason
}
export function serviceUnavailable(service: ServiceView, sameHost: boolean, hosted = false): string | undefined {
  if (service.desired !== 'running' || service.status !== 'running') return 'This service interface is not running.'
  const {presentation, url} = service.observation ?? {}
  if (presentation !== 'web/1' && presentation !== 'terminal/1') return 'This client does not support this service interface.'
  return url ? siteUnavailable(url, sameHost || hosted && service.endpoint === 'http' && service.incarnation !== undefined) : 'This service has no interface address.'
}

// What an agent's work asks of the person: an answer while it waits for one,
// or a look at its result once it stops. Work in progress, and work whose
// state is unconfirmed, asks nothing. A conversation between turns waits for
// its next message; only other work waiting there waits on the person.
export type Attention = Readonly<{label: string; problem?: boolean}>
export function instanceAttention(item: Instance): Attention | undefined {
  if (item.status === 'unknown' || item.preparing) return undefined
  if (item.waitingInput && (item.status === 'running' || !item.conversation)) return {label: 'Needs your input'}
  if (item.status === 'running') return undefined
  const outcome = item.outcome?.status
  return outcome === 'failed' || outcome === 'deadline' || outcome === 'unknown' ? {label: instanceStatus(item), problem: true}
    : {label: outcome === 'cancelled' ? 'Stopped' : 'Finished'}
}

export function instanceStatus(item: Instance) {
  if (item.preparing) return 'Starting'
  if (!item.available) return 'Needs attention'
  if (item.status === 'unknown') return 'Status unavailable'
  if (item.status === 'running') return 'Running'
  if (item.outcome && item.outcome.status !== 'completed')
    return {cancelled: 'Stopped', failed: 'Failed', deadline: 'Time limit reached', unknown: 'Result unconfirmed'}[item.outcome.status]
  // A conversation always takes the next message; only other work waits on the person.
  if (item.status === 'idle') return item.waitingInput && !item.conversation ? 'Waiting for you' : 'Ready'
  return 'Finished'
}

// Referenced work, such as a thread, as its card and its pane name it. A
// conversation that asked the person finishes its turn as one that answered
// does, and waiting for input coexists with work still under way, so neither
// tells that a question is open: both read as their execution state.
export function referenceStatus(item: Pick<Instance, 'status' | 'outcome'>): ReferenceStatus {
  if (item.status === 'running') return 'working'
  if (item.status === 'idle') return 'ready'
  if (item.status === 'unknown') return 'unknown'
  const outcome = item.outcome?.status
  return outcome === 'completed' ? 'done' : outcome === 'cancelled' ? 'stopped' : 'failed'
}
