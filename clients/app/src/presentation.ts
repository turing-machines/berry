import type {ExecutionStatus, Thread} from '../../shared/api.ts'
import type {InterfaceOffer, ServiceView} from '../../../server/presentation.ts'
import type {InstalledComponentView} from '../../../machine/ui/components.ts'
import type {ThreadStatus} from './ui/thread-status.ts'

// Selections retain identity and admitted semantics, never mutable availability
// or display metadata. A replacement with the same name cannot inherit a view.
export type OfferReference = Pick<InterfaceOffer, 'root' | 'name' | 'sessionId' | 'target' | 'scope' | 'format'> & Readonly<{selectionId?: string}>
export function offerReference(offer: InterfaceOffer): OfferReference {
  const {root, name, sessionId, target, scope, format} = offer
  return {root, name, format, ...(sessionId === undefined ? {} : {sessionId}),
    ...(target === undefined ? {} : {target}), ...(scope === undefined ? {} : {scope}),
    ...(offer.selection ? {selectionId: offer.selection.id} : {})}
}
export function resolveOffer(items: readonly InterfaceOffer[], selected: OfferReference): InterfaceOffer | undefined {
  return items.find(item => item.root === selected.root && item.name === selected.name && item.sessionId === selected.sessionId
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
  if (offer.scope === 'session' && !offer.sessionId) return 'Open a session of this agent to use this interface.'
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

// The one presentation of a thread's state, read from the server's single
// projection: the taskbar, the window bar, thread cards and History all name a
// thread by it. A conversation between turns takes the next message, and a
// thread waiting on other threads still works, so only other work that waits
// for input asks the person. Unknown is a recorded binding that is unavailable
// now: the state cannot be read, not an interruption.
type StatusSource = Pick<Thread, 'status' | 'outcome' | 'waitingInput' | 'conversation' | 'available' | 'closed' | 'preparing'>
const outcomeLabels: Readonly<Record<Exclude<NonNullable<Thread['outcome']>['status'], 'completed'>, string>> = {cancelled: 'Stopped', failed: 'Failed',
  deadline: 'Time limit reached', unknown: 'Result unconfirmed'}
export function threadStatus(item: StatusSource): ThreadStatus {
  if (item.preparing) return {label: 'Starting'}
  if (item.status === 'unknown') return {label: 'Status unavailable', problem: true}
  if (item.closed) return {label: 'Closed'}
  if (!item.available) return {label: 'Needs attention', problem: true}
  if (item.status === 'running') return {label: 'Working', working: true}
  const outcome = item.outcome?.status
  if (outcome && outcome !== 'completed') return {label: outcomeLabels[outcome], ...(outcome === 'cancelled' ? {} : {problem: true as const})}
  if (item.status === 'terminated') return {label: 'Finished'}
  return {label: item.waitingInput && !item.conversation ? 'Needs your input' : 'Ready'}
}
// A technical execution has no binding of its own to lose: it works, waits,
// or has its outcome, and is named as a thread in that state is.
export function executionStatus(execution: ExecutionStatus, conversation: boolean): ThreadStatus {
  return threadStatus({status: execution.outcome ? 'terminated' : execution.status === 'running' ? 'running' : 'idle', outcome: execution.outcome,
    waitingInput: execution.waitingInput, conversation, available: true, ...(execution.closed ? {closed: true as const} : {})})
}

// What a thread asks of the person once it changed while they looked
// elsewhere: an answer while it waits for one, even beside work still under
// way, or a look at its result once its turn ends. Work in progress, starting
// or whose state cannot be read asks nothing.
export type Attention = Readonly<{label: string; problem?: boolean}>
export function threadAttention(item: StatusSource): Attention | undefined {
  if (item.status === 'unknown' || item.preparing) return undefined
  if (item.waitingInput && (item.status === 'running' || !item.conversation)) return {label: 'Needs your input'}
  const status = threadStatus(item)
  return status.working ? undefined : status.label === 'Ready' ? {label: 'Finished'} : status
}
