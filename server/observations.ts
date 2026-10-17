import {readContent,type Content} from '../machine/ports/content.ts'
import {immutable, record} from './protocol.ts'
import type {Json} from '../machine/memory/json.ts'
import {readComponentViews, readInterfaceOffers, type InterfaceOffer} from './presentation.ts'
import type {ComponentSnapshot} from '../machine/components.ts'
import type {SecretsSnapshot} from '../machine/secrets.ts'
import {readSurface, type SurfaceReference} from '../machine/ui/content.ts'
import type {InputRequest, InputAnswer} from '../machine/ui/input.ts'
import {readInteractionRequest, readInteractionAnswer, type InteractionRequest, type InteractionAnswer} from '../machine/ui/interaction.ts'
import type {CorpusView, CorpusPage, RetrievalResult} from '../machine/retrieval.ts'
import type {ChildLimits} from '../machine/control/limits.ts'
import type {ScheduleConfiguration} from '../machine/schedules.ts'

export type {CorpusView, CorpusPage, RetrievalResult}

export type SurfaceView = SurfaceReference & {title: string; fallback: string; active: boolean; format: string; instanceId?: string}
export type UIObservation = {items: SurfaceView[]; offers?: readonly InterfaceOffer[]; pending: {id: string; error: string}[]}
export type ResolvedSurface = SurfaceView & {current: boolean; content?:Content; passive?: boolean; url?: string; initial?: Json; snapshot?: {spec: Json; renderer: string}; inputRequest?: InputRequest;
  inputResponse?: {answer: InputAnswer; outcome: null | {status: string; content: Json}};
  interactionRequest?: InteractionRequest; interactionResponse?: {answer: InteractionAnswer; outcome: null | {status: string; content: Json}}}
export type ScheduleView = {id: string; version: string; configuration: Omit<ScheduleConfiguration, 'root'> & {root: {$ref: string}};
  status: 'active' | 'paused' | 'completed' | 'failed'; next: number; runs: number; skipped: number; executionId?: string; reason?: string}
export type Notice = {id: string; title: string; text: string; createdAt: number; dismissed: boolean; presentation: 'pending' | 'claimed'}

const text = (value: unknown): value is string => typeof value === 'string'
const integer = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0
function ensure(condition: unknown, label: string): asserts condition {if (!condition) throw new Error(`Invalid ${label} observation`)}
function list(value: unknown, label: string): Record<string, unknown>[] {
  ensure(Array.isArray(value) && value.length <= 16384, label)
  return value.map(item => record(item, label))
}
function strings(value: unknown): boolean {return Array.isArray(value) && value.every(text)}
function fields(item: Record<string, unknown>, names: readonly string[]) {return names.every(name => text(item[name]))}

export type WorkspaceEntry = {name: string; type: 'directory' | 'file' | 'symlink' | 'special'}
export type WorkspaceListing = {path: string; entries: WorkspaceEntry[]; truncated: boolean}
export type WorkspaceFile = {path: string; text: string; bytes: number; truncated?: true} | {path: string; mediaType: string; raw: string; bytes: number}
  | {path: string; mediaType: string; bytes: number; ranged: true} | {path: string; refused: string}
// One part of a workspace file; size and modified identify the file it came from.
export type WorkspaceRange = {path: string; offset: number; raw: string; size: number; modified: number}
// Paths that changed, relative to the workspace root; "." stands for all of it.
export type WorkspaceChanges = {changes: string[]}

export function readWorkspaceListing(value: unknown): WorkspaceListing {
  const item = record(value, 'workspace listing')
  ensure(text(item.path) && typeof item.truncated === 'boolean', 'workspace listing')
  for (const entry of list(item.entries, 'workspace entry'))
    ensure(text(entry.name) && !!entry.name && ['directory', 'file', 'symlink', 'special'].includes(String(entry.type)), 'workspace entry')
  return immutable(item) as WorkspaceListing
}

export function readWorkspaceFile(value: unknown): WorkspaceFile {
  const item = record(value, 'workspace file')
  ensure(text(item.path) && (text(item.text) && integer(item.bytes) && (item.truncated === undefined || item.truncated === true)
    || text(item.mediaType) && text(item.raw) && integer(item.bytes) || text(item.mediaType) && integer(item.bytes) && item.ranged === true
    || text(item.refused)), 'workspace file')
  return immutable(item) as WorkspaceFile
}

export function readWorkspaceRange(value: unknown): WorkspaceRange {
  const item = record(value, 'workspace range')
  ensure(text(item.path) && integer(item.offset) && text(item.raw) && integer(item.size) && typeof item.modified === 'number', 'workspace range')
  return immutable(item) as WorkspaceRange
}

export function readWorkspaceChanges(value: unknown): WorkspaceChanges {
  const item = record(value, 'workspace changes')
  ensure(Array.isArray(item.changes) && item.changes.length > 0 && item.changes.length <= 256 && strings(item.changes)
    && item.changes.every(path => !!path), 'workspace changes')
  return immutable(item) as WorkspaceChanges
}

export type MachineLimitsView = {version: number; selected: ChildLimits; applied: ChildLimits; reopenRequired: boolean}

export function readMachineLimits(value: unknown): MachineLimitsView | null {
  const item = record(value, 'configuration')
  if (item.limits === undefined || item.limits === null) return null
  const limits = record(item.limits, 'machine limits')
  ensure(integer(limits.version) && Number(limits.version) > 0 && typeof limits.reopenRequired === 'boolean', 'machine limits')
  for (const name of ['selected', 'applied']) {
    const values = record(limits[name], 'machine limits')
    ensure(['calls', 'steps', 'concurrency', 'timeout'].every(key => integer(values[key]) && Number(values[key]) >= (key === 'calls' ? 0 : 1)), 'machine limits')
  }
  return immutable(limits) as MachineLimitsView
}

export function readCorpus(value: unknown): CorpusView {
  const item = record(value, 'corpus')
  ensure(['version', 'passages', 'missing', 'indexed'].every(name => integer(item[name]))
    && (item.root === null || text(item.root)), 'corpus')
  const limits = record(item.limits, 'corpus limits')
  ensure(['passages', 'passageBytes', 'corpusBytes', 'dimensions', 'resultBytes', 'pageBytes', 'updatePassages', 'vectorValues']
    .every(name => integer(limits[name]) && Number(limits[name]) > 0), 'corpus limits')
  if (item.space !== null) {
    const space = record(item.space, 'embedding space')
    ensure(text(space.space) && integer(space.dimensions) && Number(space.dimensions) > 0
      && ['none', 'l2'].includes(String(space.normalization)), 'embedding space')
  }
  return immutable(item) as CorpusView
}

export function readUI(value: unknown): UIObservation {
  const item = record(value, 'UI')
  for (const surface of list(item.items, 'surfaces')) {
    readSurface({surface: surface.surface, revision: surface.revision})
    ensure(fields(surface, ['surface', 'title', 'fallback', 'format']) && integer(surface.revision) && Number(surface.revision) > 0
      && typeof surface.active === 'boolean' && (surface.instanceId === undefined || text(surface.instanceId)), 'surface')
  }
  for (const pending of list(item.pending, 'pending UI interactions')) ensure(fields(pending, ['id', 'error']), 'pending UI interaction')
  if (item.offers !== undefined) readInterfaceOffers(item.offers)
  return immutable(item) as UIObservation
}

export function readResolvedSurface(value: unknown, source: SurfaceReference): ResolvedSurface {
  const item = record(value, 'resolved surface')
  readUI({items: [item], pending: []})
  ensure(item.surface === source.surface && item.revision === source.revision && typeof item.current === 'boolean', 'resolved publication identity')
  if (item.content !== undefined) ensure(item.format==='json-render' && item.passive===true && !item.url && !!readContent(item.content as Json), 'attachment content')
  if (item.snapshot !== undefined) {
    const snapshot = record(item.snapshot, 'historical document')
    ensure(!item.current && item.format === 'json-render' && text(snapshot.renderer) && Object.hasOwn(snapshot, 'spec'), 'historical document')
  }
  ensure(item.passive === undefined || typeof item.passive === 'boolean' && (!item.passive || item.format === 'json-render'), 'passive catalog document')
  ensure(item.format === 'input' ? (item.inputRequest !== undefined) !== (item.interactionRequest !== undefined) && item.url === undefined && item.initial === undefined
    : item.inputRequest === undefined && item.inputResponse === undefined && item.interactionRequest === undefined && item.interactionResponse === undefined, 'native input presentation')
  ensure(item.inputResponse === undefined || item.inputRequest !== undefined, 'input response request')
  ensure(item.interactionResponse === undefined || item.interactionRequest !== undefined, 'interaction response request')
  if (item.interactionRequest !== undefined) {
    const request=readInteractionRequest(item.interactionRequest,true)
    if (item.interactionResponse !== undefined) {
      const response=record(item.interactionResponse, 'interaction response')
      readInteractionAnswer(request,response.answer)
      if (response.outcome !== null) {
        const outcome=record(response.outcome, 'interaction outcome')
        ensure(['completed', 'failed', 'cancelled', 'deadline', 'unknown'].includes(String(outcome.status)) && Object.hasOwn(outcome,'content'), 'interaction outcome')
      }
    }
  }
  if (item.url !== undefined) {
    ensure(text(item.url), 'mount URL')
    const url = new URL(item.url)
    ensure(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password, 'mount URL')
  }
  if (item.inputRequest !== undefined) {
    const input = record(item.inputRequest, 'input request')
    ensure(text(input.question) && typeof input.multiple === 'boolean' && typeof input.allowText === 'boolean', 'input request')
    for (const option of list(input.options, 'input options')) ensure(fields(option, ['id', 'label']), 'input option')
  }
  if (item.inputResponse !== undefined) {
    const response = record(item.inputResponse, 'input response'), answer = record(response.answer, 'input answer')
    ensure(['answered', 'declined'].includes(String(answer.status)) && strings(answer.selected) && text(answer.text), 'input answer')
    if (response.outcome !== null) {
      const outcome = record(response.outcome, 'input outcome')
      ensure(['completed', 'failed', 'cancelled', 'deadline', 'unknown'].includes(String(outcome.status)) && Object.hasOwn(outcome, 'content'), 'input outcome')
    }
  }
  return immutable(item) as ResolvedSurface
}

export function readSchedules(value: unknown): {items: ScheduleView[]; error?: string} {
  const item = record(value, 'schedules')
  for (const schedule of list(item.items, 'schedules')) {
    const configuration = record(schedule.configuration, 'schedule configuration'), root = record(configuration.root, 'schedule preparation')
    const limits = record(configuration.limits, 'schedule limits')
    ensure(fields(schedule, ['id', 'version']) && ['active', 'paused', 'completed', 'failed'].includes(String(schedule.status))
      && ['next', 'runs', 'skipped'].every(key => integer(schedule[key]))
      && (schedule.reason === undefined || text(schedule.reason)) && (schedule.executionId === undefined || text(schedule.executionId)), 'schedule')
    ensure(fields(configuration, ['name', 'entry']) && text(root.$ref) && /^sha256:[a-f0-9]{64}$/.test(root.$ref)
      && integer(configuration.start) && ['skip', 'latest'].includes(String(configuration.missed))
      && ['interval', 'until', 'maxRuns'].every(key => configuration[key] === undefined || integer(configuration[key]) && Number(configuration[key]) > 0)
      && ['agent', 'instance'].every(key => configuration[key] === undefined || text(configuration[key]))
      && ['calls', 'steps', 'concurrency', 'timeout'].every(key => integer(limits[key])), 'schedule configuration')
  }
  ensure(item.error === undefined || text(item.error), 'schedule error')
  return immutable(item) as {items: ScheduleView[]; error?: string}
}

export function readNotifications(value: unknown): {items: Notice[]} {
  const item = record(value, 'notifications')
  for (const notice of list(item.items, 'notifications')) ensure(fields(notice, ['id', 'title', 'text']) && integer(notice.createdAt)
    && typeof notice.dismissed === 'boolean' && ['pending', 'claimed'].includes(String(notice.presentation)), 'notification')
  return immutable(item) as {items: Notice[]}
}

export function readSecrets(value: unknown): SecretsSnapshot {
  const item = record(value, 'Secrets')
  ensure(item.contract === 'secrets-v1', 'Secrets contract')
  const metadata = (entry: Record<string, unknown>) => {
    ensure(fields(entry, ['name', 'hint']) && strings(entry.uses) && (entry.origin === undefined || text(entry.origin)), 'credential metadata')
    ensure(!Object.hasOwn(entry, 'value'), 'credential metadata contains a value')
  }
  for (const store of list(item.stores, 'credential stores')) {
    ensure(fields(store, ['id', 'identity', 'name', 'revision']) && typeof store.available === 'boolean' && typeof store.writable === 'boolean'
      && (store.reason === undefined || text(store.reason)), 'credential store')
    list(store.entries, 'credential metadata').forEach(metadata)
  }
  for (const entry of list(item.entries, 'credential references')) {
    metadata(entry)
    ensure(fields(entry, ['id', 'store', 'identity', 'item', 'revision']) && typeof entry.available === 'boolean', 'credential reference')
  }
  for (const entry of list(item.imports, 'credential imports')) ensure(fields(entry, ['name', 'status', 'reason']), 'credential import')
  return immutable(item) as SecretsSnapshot
}

// This is the public observation shape. Configuration and resource descriptors
// stay opaque JSON here; their owning admission contracts validate mutations.
export function readComponents(value: unknown): ComponentSnapshot {
  const item = record(value, 'components')
  ensure(item.contract === 'components-v1' && item.application === 'next-host-open', 'component contract')
  const pkg = (value: unknown) => {
    const item = record(value, 'component package')
    ensure(fields(item, ['id', 'revision']) && strings(item.dependencies) && strings(item.capabilities), 'component package')
    for (const field of ['optionalDependencies', 'contracts', 'secretUses']) ensure(item[field] === undefined || strings(item[field]), 'component package list')
    if (item.presentation !== undefined) ensure(fields(record(item.presentation, 'component presentation'), ['name', 'description', 'publisher', 'version', 'family']), 'component presentation')
    if (item.credentials !== undefined) for (const entry of list(item.credentials, 'component credentials')) ensure(strings(entry.path) && text(entry.destination)
      && (entry.environment === undefined || strings(entry.environment)) && (entry.managed === undefined || typeof entry.managed === 'boolean'), 'component credential')
    return item
  }
  list(item.packages, 'component packages').forEach(pkg)
  for (const entry of list(item.selections, 'component selections')) {
    ensure(text(entry.id) && integer(entry.version), 'component selection')
    if (entry.selection !== null) {
      const selection = record(entry.selection, 'component selection')
      pkg(selection.package)
      ensure(typeof selection.enabled === 'boolean' && Object.values(record(selection.dependencies, 'component dependencies')).every(text), 'component selection')
    }
  }
  const activation = record(item.activation, 'component activation')
  readComponentViews(activation.views)
  ensure(Array.isArray(activation.services), 'component services')
  for (const binding of list(activation.bindings, 'component bindings')) {
    ensure(text(binding.id) && (binding.revision === null || text(binding.revision)) && integer(binding.appliedVersion)
      && ['pending', 'ready', 'failed', 'unavailable'].includes(String(binding.status)), 'component binding')
    for (const name of ['capabilities', 'providers']) ensure(binding[name] === undefined || strings(binding[name]), 'component binding list')
    for (const name of ['reason', 'resourceError']) ensure(binding[name] === undefined || text(binding[name]), 'component diagnostic')
    ensure(binding.refreshableResources === undefined || typeof binding.refreshableResources === 'boolean', 'component refresh')
    if (binding.resources !== undefined) list(binding.resources, 'component resources')
  }
  return immutable(item) as ComponentSnapshot
}
