import {Binding, type BindingDefinition} from '../../linking/binding.ts'
import type {Schema} from '../../linking/contract.ts'
import {Linkage} from '../../linking/linkage.ts'
import type {Value} from '../../memory/value.ts'
import {mergeModelConfig, pruneModelConfig, validateModelConfig} from '../../models/config.ts'
import {isModelKind, type ModelKind} from '../../models/kind.ts'
import {isObject, sameValue} from '../../../utils/object.ts'
import {activeModelFromBody, defaultModelSlot, readModelSettingsSpec, type ActiveModel, type ModelResolutionSource, type ModelSettingsSpec, type SessionSlotView} from '../call/telemetry.ts'
import {SessionRefused} from '../session-refused.ts'
import type {SessionAuthority} from './authority.ts'

export type SessionConfiguration = Readonly<{
  model?: ActiveModel
  config?: Readonly<Record<string, Value>>
  slots?: Readonly<Record<string, SessionSlotView>>
}>

export type SessionModelOption = Readonly<{
  kind?: ModelKind
  provider: string
  model: string
  selected?: boolean
  settings?: ModelSettingsSpec
}>

export type SessionModelsView = Readonly<{
  models: readonly SessionModelOption[]
  current?: ActiveModel
  config?: Readonly<Record<string, Value>>
  slots?: Readonly<Record<string, SessionSlotView>>
}>

export type SessionConfigureRequest = Readonly<{
  slot?: string
  model?: Readonly<{provider?: string; model: string}> | null
  config?: Readonly<Record<string, Value>>
}>

export type SessionModelResolver = Readonly<{
  refresh?(binding: Binding): BindingDefinition | undefined
  list(signal: AbortSignal, kinds: ReadonlySet<ModelKind>): Promise<readonly SessionModelOption[]>
  resolve(choice: Readonly<{provider?: string; model: string}> | undefined, signal: AbortSignal, kind: ModelKind, interactive: boolean):
    Promise<Readonly<{binding: BindingDefinition; validation?: BindingDefinition}>>
}>

export type SessionConfigureInput = Readonly<{
  slot?: string
  model?: BindingDefinition | null
  config?: Readonly<Record<string, Value>>
  validateBinding?: BindingDefinition
  preserveSource?: boolean
  reset?: boolean
}>

type DeclaredSlot = Readonly<{
  kind?: ModelKind
  slot: string
  importKey: string
  pinned: boolean
  baselineSource: ModelResolutionSource
  description?: string
}>

export type DeferredSlot = Readonly<{
  model?: ActiveModel
  slot: string
  kind: ModelKind
  pinned: boolean
  description?: string
  config?: Readonly<Record<string, Value>>
}>

export type SlotConfiguration = Readonly<{
  active: Linkage
  authority: SessionAuthority
  slotConfigs: ReadonlyMap<string, Readonly<Record<string, Value>>>
  views: Readonly<Record<string, SessionSlotView>>
  deferred: readonly DeferredSlot[]
  primary: string | undefined
  original: ReadonlyMap<string, Binding>
  kind: ReadonlyMap<string, ModelKind>
  target: ReadonlyMap<string, Binding>
}>

export function bindingSlotMeta(binding: Binding): DeclaredSlot | undefined {
  const value = binding.body.value
  if (!isObject(value) || typeof value.modelSlot !== 'string' || typeof value.modelImport !== 'string') return undefined
  if (!Object.hasOwn(binding.imports, value.modelImport)) return undefined
  const baselineSource: ModelResolutionSource = value.modelSource === 'agent' || value.modelSource === 'session' ? value.modelSource : 'runtime'
  return {
    slot: value.modelSlot,
    ...(isModelKind(value.modelKind) && {kind: value.modelKind}),
    importKey: value.modelImport,
    pinned: value.modelPinned === true,
    baselineSource,
    ...(typeof value.modelDescription === 'string' && value.modelDescription && {description: value.modelDescription}),
  }
}

export function configSchemaOf(binding: Binding): Schema | undefined {
  const input = binding.contract.definition.input
  if (!isObject(input) || !isObject(input.properties) || !isObject(input.properties.config)) return undefined
  return input.properties.config as Schema
}

export function validateSlotConfig(binding: Binding, config: Readonly<Record<string, Value>>): void {
  validateModelConfig(configSchemaOf(binding), config)
}

export function pruneIncompatibleConfig(binding: Binding, config: Readonly<Record<string, Value>> | undefined): Readonly<Record<string, Value>> | undefined {
  return pruneModelConfig(configSchemaOf(binding), config)
}

// Apply the selected targets to every owner in a single graph capture.
// Local routine IDs can change with package content. Slot names survive it.
export function bindModels(graph: Linkage, targets: ReadonlyMap<string, Binding>, valueBytes: number, markSource?: ModelResolutionSource): Linkage {
  const changed = new Map<string, Binding>()
  for (const binding of graph.bindings.values()) {
    const meta = bindingSlotMeta(binding)
    if (!meta) continue
    const next = targets.get(meta.slot)
    if (!next) continue
    const original = graph.import(binding.id, meta.importKey)
    const mark = Boolean(markSource && meta.baselineSource !== markSource && isObject(binding.body.value))
    if (original.id === next.id && !mark) continue
    if (!original.contract.sameRequiredEnvelope(next.contract)) throw new Error(`Replacement ${next.id} does not match contract of ${meta.importKey}`)
    const body = mark ? {...(binding.body.value as Record<string, Value>), modelSource: markSource!} : binding.body.value
    changed.set(binding.id, binding.withImports({...binding.imports, [meta.importKey]: next.id}, valueBytes, body))
    changed.set(next.id, next)
  }
  return changed.size ? Linkage.prepare(graph.root, {get: id => changed.get(id) ?? graph.get(id)}, valueBytes).capture() : graph
}

export function deriveSlots(baseline: Linkage, active: Linkage, authority: SessionAuthority, slotConfigs: SlotConfiguration['slotConfigs']): SlotConfiguration {
  const views: Record<string, SessionSlotView> = {}
  const deferred: DeferredSlot[] = []
  const kind = new Map<string, ModelKind>()
  const target = new Map<string, Binding>()
  let firstConfigurable: string | undefined
  const original = active === baseline ? target : new Map<string, Binding>()
  for (const binding of active.bindings.values()) {
    const meta = bindingSlotMeta(binding)
    if (!meta || target.has(meta.slot)) continue
    const activeTarget = active.import(binding.id, meta.importKey)
    const slotKind = meta.kind ?? 'generation'
    const config = slotConfigs.get(meta.slot)
    kind.set(meta.slot, slotKind)
    target.set(meta.slot, activeTarget)
    if (active !== baseline) {
      const base = baseline.get(binding.id)
      if (base && base.definition.packageOrigin?.root === binding.definition.packageOrigin?.root) {
        const baseMeta = bindingSlotMeta(base)
        if (baseMeta?.slot === meta.slot) original.set(meta.slot, baseline.import(base.id, baseMeta.importKey))
      }
    }
    if (!meta.pinned) firstConfigurable ??= meta.slot
    const info = activeModelFromBody(activeTarget.id, activeTarget.body.value)
    const body = isObject(activeTarget.body.value) ? activeTarget.body.value : undefined
    if (!info || body?.deferred === true) {
      deferred.push(Object.freeze({
        ...(info && {model: info}),
        slot: meta.slot,
        kind: slotKind,
        pinned: meta.pinned,
        ...(meta.description && {description: meta.description}),
        ...(config && {config}),
      }))
      if (!info) continue
    }
    const settings = readModelSettingsSpec(configSchemaOf(activeTarget), body ? {
      contextTokens: body.contextTokens,
      maxOutputTokens: body.maxOutputTokens,
    } : undefined)
    const baseTarget = original.get(meta.slot)
    const source: ModelResolutionSource = baseTarget && activeTarget.id !== baseTarget.id ? 'session' : meta.baselineSource
    views[meta.slot] = Object.freeze({
      slot: meta.slot,
      ...(meta.kind && {kind: meta.kind}),
      provider: info.provider,
      model: info.model,
      source,
      pinned: meta.pinned,
      ...(meta.description && {description: meta.description}),
      ...(config && {config}),
      ...(settings && {settings}),
    })
  }
  const primary = target.has(defaultModelSlot) ? defaultModelSlot : firstConfigurable ?? target.keys().next().value
  return {active, authority, slotConfigs, views: Object.freeze(views), deferred: Object.freeze(deferred), primary, original, kind, target}
}

export function toSlotConfigMap(
  slotConfigs?: Readonly<Record<string, Readonly<Record<string, Value>>>>,
): ReadonlyMap<string, Readonly<Record<string, Value>>> {
  const out = new Map<string, Readonly<Record<string, Value>>>()
  for (const [slot, cfg] of Object.entries(slotConfigs ?? {})) {
    const cleaned = mergeModelConfig(undefined, cfg)
    if (cleaned) out.set(slot, cleaned)
  }
  return out
}

function configuration(slots: SessionConfiguration['slots'], key: string, config: SessionConfiguration['config']): SessionConfiguration {
  const primary = slots?.[key]
  return Object.freeze({
    ...(primary && {model: Object.freeze({provider: primary.provider, model: primary.model})}),
    ...(config && {config}),
    ...(slots && Object.keys(slots).length > 0 && {slots}),
  })
}

export function configurationOf({views, primary, slotConfigs}: SlotConfiguration): SessionConfiguration {
  const key = primary ?? defaultModelSlot
  return configuration(views, key, slotConfigs.get(key))
}

export type SavedSlots = Readonly<{
  primarySlot?: string
  slotConfigs?: Readonly<Record<string, Readonly<Record<string, Value>>>>
  slots?: Readonly<Record<string, SessionSlotView>>
}>

export function configurationFromCheckpoint(meta: SavedSlots): SessionConfiguration {
  const key = meta.primarySlot ?? defaultModelSlot
  return configuration(meta.slots, key, meta.slotConfigs?.[key])
}

export function computeSlotConfiguration(baseline: Linkage, current: SlotConfiguration, update: SessionConfigureInput, valueBytes: number): SlotConfiguration {
  const {active, authority, slotConfigs} = current
  const targetSlot = update.slot ?? current.primary ?? defaultModelSlot
  if (!current.target.has(targetSlot) && (update.model !== undefined || update.slot !== undefined && current.target.size)) {
    throw new SessionRefused(current.target.size ? 'Unknown model slot: ' + targetSlot : 'Session has no configurable model slot', 'MODEL_UNAVAILABLE')
  }

  let nextLinkage = active
  let nextAuthority = authority
  let targetBinding = current.target.get(targetSlot)

  if (update.model !== undefined) {
    const bound = update.model && new Binding(update.model, valueBytes)
    targetBinding = bound ?? current.original.get(targetSlot) ?? current.target.get(targetSlot)!
    const markSource: ModelResolutionSource | undefined = bound && !update.preserveSource && !current.original.has(targetSlot)
      ? (update.reset ? 'runtime' : 'session') : undefined
    const rebound = bindModels(active, new Map([[targetSlot, targetBinding]]), valueBytes, markSource)
    nextLinkage = rebound.content.ref === baseline.content.ref ? baseline : rebound
    if (bound) nextAuthority = authority.withPermissions([bound.id], valueBytes)
  }

  let nextSlotConfig = slotConfigs.get(targetSlot)
  const validationBinding = update.validateBinding ? new Binding(update.validateBinding, valueBytes) : targetBinding
  if (update.model !== undefined && validationBinding) nextSlotConfig = pruneIncompatibleConfig(validationBinding, nextSlotConfig)
  if (update.config !== undefined) {
    nextSlotConfig = mergeModelConfig(nextSlotConfig, update.config)
    if (nextSlotConfig && validationBinding) validateSlotConfig(validationBinding, nextSlotConfig)
  }
  if (sameValue(slotConfigs.get(targetSlot) ?? null, nextSlotConfig ?? null)) {
    return active === nextLinkage && authority === nextAuthority ? current : deriveSlots(baseline, nextLinkage, nextAuthority, slotConfigs)
  }
  const changed = new Map(slotConfigs)
  if (nextSlotConfig) changed.set(targetSlot, nextSlotConfig)
  else changed.delete(targetSlot)
  return deriveSlots(baseline, nextLinkage, nextAuthority, changed)
}

// Single SSOT for resolving a session's offered models, active slot views,
// deferred slot defaults, and parked selected-model-v1 settings enrichment.
export async function resolveSessionModels(
  configuration: SessionConfiguration | undefined,
  deferred: Readonly<{primary: string | undefined; slots: readonly DeferredSlot[]}> | undefined,
  resolver: SessionModelResolver | undefined,
  signal: AbortSignal,
): Promise<SessionModelsView> {
  const kinds = new Set<ModelKind>([
    ...Object.values(configuration?.slots ?? {}).map(slot => slot.kind ?? 'generation' as const),
    ...(deferred?.slots ?? []).map(slot => slot.kind),
  ])
  if (!kinds.size) kinds.add('generation')
  const offered = resolver ? await resolver.list(signal, kinds) : []
  let current = configuration?.model
  const slots = {...configuration?.slots}
  const pending = deferred?.slots ?? Object.values(slots).filter(slot => !slot.settings).map(slot => ({...slot, model: slot}))
  for (const slot of pending) {
    const effective = offered.find(item => (item.kind ?? 'generation') === (slot.kind ?? 'generation') && (slot.model
      ? item.provider === slot.model.provider && item.model === slot.model.model : item.selected))
    if (!effective || !deferred && !effective.settings) continue
    slots[slot.slot] = Object.freeze({...slot, provider: effective.provider, model: effective.model,
      source: slots[slot.slot]?.source ?? 'runtime', ...(effective.settings && {settings: effective.settings})})
    if (!current && slot.slot === deferred?.primary) current = Object.freeze({provider: effective.provider, model: effective.model})
  }
  const models = offered.map(item => ({...item,
    selected: current ? item.provider === current.provider && item.model === current.model : !!item.selected,
  }))
  return Object.freeze({
    models: Object.freeze(models),
    ...(current && {current}),
    ...(configuration?.config && {config: configuration.config}),
    ...(Object.keys(slots).length && {slots: Object.freeze(slots)}),
  })
}

export async function resolveSlotConfigureInput(
  update: SessionConfigureRequest,
  slotInfo: (slot?: string) => Readonly<{kind: ModelKind; hasOriginal: boolean}> | undefined,
  deferred: Readonly<{primary: string | undefined; slots: readonly DeferredSlot[]}>,
  resolver: SessionModelResolver | undefined,
  signal: AbortSignal,
): Promise<SessionConfigureInput> {
  const slot = deferred.slots.find(item => item.slot === (update.slot ?? deferred.primary))
  if (update.model) {
    if (!resolver) throw new SessionRefused('Dynamic model selection is unavailable on this runtime', 'MODEL_UNAVAILABLE')
    const info = slotInfo(update.slot)
    if (!info) throw new SessionRefused('Unknown model slot: ' + (update.slot ?? deferred.primary ?? defaultModelSlot), 'MODEL_UNAVAILABLE')
    const {binding, validation} = await resolver.resolve(update.model, signal, info.kind, !!slot)
    return {...update, model: binding, ...(validation && {validateBinding: validation})}
  }
  const {model, ...rest} = update
  if (model === null) {
    const info = slotInfo(update.slot)
    if (!info || info.hasOriginal || !resolver) return {...rest, model}
    const {binding, validation} = await resolver.resolve(undefined, signal, info.kind, !!slot)
    return {...rest, model: binding, reset: true, ...(validation && {validateBinding: validation})}
  }
  if (!slot || update.config === undefined || !resolver) return rest
  return {...rest, validateBinding: (await resolver.resolve(slot.model, signal, slot.kind, false)).binding}
}
