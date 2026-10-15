import {immutable, record} from './protocol.ts'
import type {InstallationSelection} from '../machine/installations.ts'
import type {InstalledComponentView} from '../machine/ui/components.ts'
import type {Service} from '../machine/services.ts'

// Presentation declarations identify a supported interaction profile. Neither
// a URL nor a Tool name can declare the profile or ownership of its input.
export type InterfaceOffer = Readonly<{root: string; name: string; title: string; fallback: string; format: string;
  target?: string; scope?: 'instance'; instanceId?: string; available: boolean; reason?: string; selection?: InstallationSelection}>
export type ServiceView = Pick<Service, 'id' | 'name' | 'driver' | 'desired' | 'status' | 'reason' | 'instanceId'> & Partial<Pick<Service, 'restore' | 'configuration'>> & Readonly<{
  incarnation?: number;
  endpoint?: 'http';
  observation?: Readonly<{presentation?: string; url?: string; stdout?: string; stderr?: string; reason?: string;
    screen?: Readonly<{lines: readonly string[]}>}>}>

const text = (value: unknown): value is string => typeof value === 'string'
const optional = (value: unknown, check: (value: unknown) => boolean) => value === undefined || check(value)

export function readInterfaceOffers(value: unknown): readonly InterfaceOffer[] {
  if (!Array.isArray(value) || value.length > 16384) throw new Error('Invalid interface offers')
  const identities = new Set<string>()
  for (const entry of value) {
    const item = record(entry, 'interface offer')
    if (!text(item.root) || !text(item.name) || !text(item.title) || !text(item.fallback) || !text(item.format)
      || !item.root || !item.name || !item.format || typeof item.available !== 'boolean'
      || !optional(item.target, text) || !optional(item.instanceId, text) || !optional(item.reason, text)
      || item.scope !== undefined && item.scope !== 'instance') throw new Error('Invalid interface offer')
    if (item.selection !== undefined) {
      const selection = record(item.selection, 'interface selection')
      if (!text(selection.id) || !text(selection.root) || !Number.isSafeInteger(selection.version) || Number(selection.version) < 0)
        throw new Error('Invalid interface selection')
    }
    const identity = JSON.stringify([item.root, item.name, item.instanceId, (item.selection as {id?: string} | undefined)?.id])
    if (identities.has(identity)) throw new Error('Duplicate interface offer identity')
    identities.add(identity)
  }
  return immutable(value) as readonly InterfaceOffer[]
}

export function readComponentViews(value: unknown): readonly InstalledComponentView[] {
  if (!Array.isArray(value) || value.length > 16384) throw new Error('Invalid component views')
  const identities = new Set<string>()
  for (const entry of value) {
    const item = record(entry, 'component view')
    if (![item.id, item.owner, item.revision, item.title, item.profile, item.resource].every(value => text(value) && !!value)
      || typeof item.available !== 'boolean' || !optional(item.reason, text)) throw new Error('Invalid component view')
    const identity = JSON.stringify([item.owner, item.id, item.revision])
    if (identities.has(identity)) throw new Error('Duplicate component view identity')
    identities.add(identity)
  }
  return immutable(value) as readonly InstalledComponentView[]
}

export function readServices(value: unknown): Readonly<{items: readonly ServiceView[]; error?: string}> {
  const page = record(value, 'services observation')
  if (!Array.isArray(page.items) || !optional(page.error, text)) throw new Error('Invalid services observation')
  for (const entry of page.items) {
    const item = record(entry, 'service')
    if (![item.id, item.name, item.driver].every(value => text(value) && !!value) || !optional(item.instanceId, text)
      || !optional(item.reason, text) || !optional(item.restore, value => typeof value === 'boolean')
      || !optional(item.incarnation, value => Number.isSafeInteger(value) && Number(value) >= 0)
      || item.endpoint !== undefined && item.endpoint !== 'http' || !['running', 'stopped'].includes(String(item.desired))
      || !['starting', 'running', 'stopped', 'completed', 'failed', 'unknown'].includes(String(item.status))) throw new Error('Invalid service')
    if (item.observation !== undefined) {
      const observation = record(item.observation, 'service observation')
      if (![observation.presentation, observation.url, observation.stdout, observation.stderr, observation.reason].every(value => optional(value, text)))
        throw new Error('Invalid service presentation')
      if (observation.url !== undefined && (observation.presentation === 'web/1' || observation.presentation === 'terminal/1')) {
        const url = new URL(observation.url as string)
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid service presentation URL')
      }
      if (observation.screen !== undefined) {
        const screen = record(observation.screen, 'terminal screen')
        if (!Array.isArray(screen.lines) || !screen.lines.every(text)) throw new Error('Invalid terminal screen')
      }
    }
  }
  return immutable(page) as Readonly<{items: readonly ServiceView[]; error?: string}>
}

// The installed agent a process site works for: the prepared root its JSONL
// recipient calls. Retained configuration may hold the root as a reference.
export function serviceRecipient(service: ServiceView): string | undefined {
  const root = (service.configuration as {recipient?: {root?: unknown} | null} | null | undefined)?.recipient?.root
  const ref = (root as {$ref?: unknown} | null | undefined)?.$ref
  return typeof root === 'string' ? root : typeof ref === 'string' ? ref : undefined
}

export function servicePresentation(service: ServiceView): 'web/1' | 'terminal/1' | undefined {
  if (service.desired !== 'running' || service.status !== 'running' || !service.observation?.url) return
  const profile = service.observation.presentation
  if (profile === 'web/1' || profile === 'terminal/1') return profile
}

export type BrowserState = Readonly<{type: 'state'; embedded: boolean; active: string | null; busy: boolean; model: boolean;
  callId?: string; tabs: readonly Readonly<{id: string; title: string; url: string}>[]}>
export type BrowserEvent = BrowserState | Readonly<{type: 'frame'; pageId: string; data: string; width: number; height: number}>
  | Readonly<{type: 'error'; message: string}>
export function readBrowserEvent(value: unknown): BrowserEvent {
  const item = record(value, 'browser observation')
  if (item.type === 'state' && typeof item.embedded === 'boolean' && typeof item.busy === 'boolean' && typeof item.model === 'boolean'
    && (item.active === null || text(item.active)) && optional(item.callId, text) && Array.isArray(item.tabs)
    && item.tabs.every(tab => tab && [tab.id, tab.title, tab.url].every(text))) return immutable(item) as BrowserState
  if (item.type === 'frame' && text(item.pageId) && text(item.data) && item.data.length <= 1_900_000
    && Number.isSafeInteger(item.width) && Number(item.width) > 0 && Number.isSafeInteger(item.height) && Number(item.height) > 0)
    return immutable(item) as BrowserEvent
  if (item.type === 'error' && text(item.message)) return immutable(item) as BrowserEvent
  throw new Error('Invalid browser observation')
}
