import {isObject} from '../../../utils/object.ts'
import {orderEffortLevels} from '../../models/effort.ts'
import {isModelKind, type ModelKind} from '../../models/kind.ts'
import {nameSchema} from '../../history/name.ts'
import type {Value} from '../../memory/value.ts'
import {isSessionUsage, sessionSummarySchema, type SessionBudget, type SessionUsage} from '../session/summary.ts'

export const defaultModelSlot = 'default'
export const pinnedSlotPrefix = 'pin:'
const slotNamePattern = /^[a-z][a-z0-9._-]{0,63}$/

export function isModelSlotName(value: unknown): value is string {
  return typeof value === 'string' && slotNamePattern.test(value)
}

export function isSessionSlotId(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(pinnedSlotPrefix)
    ? value.length > pinnedSlotPrefix.length && value.length <= pinnedSlotPrefix.length + nameSchema.maxLength
    : isModelSlotName(value)
}

export type ActiveModel = Readonly<{provider: string; model: string}>
export function isActiveModel(value: unknown): value is ActiveModel {
  return isObject(value) && typeof value.provider === 'string' && !!value.provider && typeof value.model === 'string' && !!value.model
}
export type ModelResolutionSource = 'runtime' | 'agent' | 'session'

export type ModelSettingsSpec = Readonly<{
  effort?: readonly string[]
  temperature?: Readonly<{min: number; max: number}>
  maxOutputTokens?: number
  contextTokens?: number
}>

export type SessionSlotView = Readonly<{
  kind?: ModelKind
  slot: string
  provider: string
  model: string
  source: ModelResolutionSource
  pinned: boolean
  description?: string
  config?: Readonly<Record<string, Value>>
  settings?: ModelSettingsSpec
}>

export function activeModelFromBody(bindingId: string, body: Value): ActiveModel | undefined {
  if (!isObject(body) || typeof body.model !== 'string' || !body.model) return undefined
  const provider = typeof body.provider === 'string' && body.provider ? body.provider : bindingId.split('/')[0] || 'model'
  return Object.freeze({provider, model: body.model})
}

function configBranches(schema: unknown): readonly Readonly<Record<string, unknown>>[] {
  if (!isObject(schema)) return []
  if (Array.isArray(schema.allOf)) return schema.allOf.flatMap(branch => configBranches(branch))
  return [schema]
}

// Single SSOT derivation of editable model settings from a model's JSON Schema
// (both catalog row.settings and GenerationContract input.properties.config).
export function readModelSettingsSpec(
  configSchema: unknown,
  extra?: Readonly<{contextTokens?: unknown; maxOutputTokens?: unknown}>,
): ModelSettingsSpec | undefined {
  const branches = configBranches(configSchema)
  let effort: string[] | undefined
  let effortSupported = branches.length > 0
  let tempMin: number | undefined
  let tempMax: number | undefined
  let tempSupported = branches.length > 0
  let maxOut = typeof extra?.maxOutputTokens === 'number' && Number.isFinite(extra.maxOutputTokens) ? extra.maxOutputTokens : undefined
  const contextTokens = typeof extra?.contextTokens === 'number' && Number.isFinite(extra.contextTokens) ? extra.contextTokens : undefined

  for (const branch of branches) {
    const props = isObject(branch.properties) ? branch.properties : undefined
    const closed = branch.additionalProperties === false
    const eff = props && isObject(props.effort) ? props.effort : undefined
    if (eff && Array.isArray(eff.enum) && eff.enum.every((v): v is string => typeof v === 'string')) {
      effort = effort ? effort.filter(v => (eff.enum as readonly string[]).includes(v)) : [...eff.enum]
    } else if (closed && !eff) {
      effortSupported = false
    }
    const temp = props && isObject(props.temperature) ? props.temperature : undefined
    if (temp) {
      if (typeof temp.minimum === 'number') tempMin = tempMin === undefined ? temp.minimum : Math.max(tempMin, temp.minimum)
      if (typeof temp.maximum === 'number') tempMax = tempMax === undefined ? temp.maximum : Math.min(tempMax, temp.maximum)
    } else if (closed) {
      tempSupported = false
    }
    const mot = props && isObject(props.max_output_tokens) ? props.max_output_tokens : undefined
    if (mot && typeof mot.maximum === 'number') {
      maxOut = maxOut === undefined ? mot.maximum : Math.min(maxOut, mot.maximum)
    }
  }

  const spec: {
    effort?: readonly string[]
    temperature?: Readonly<{min: number; max: number}>
    maxOutputTokens?: number
    contextTokens?: number
  } = {}
  const orderedEffort = effortSupported && effort ? orderEffortLevels(effort) : undefined
  if (orderedEffort?.length) spec.effort = orderedEffort
  if (tempSupported && tempMin !== undefined && tempMax !== undefined && tempMin <= tempMax) {
    spec.temperature = Object.freeze({min: tempMin, max: tempMax})
  }
  if (maxOut !== undefined) spec.maxOutputTokens = maxOut
  if (contextTokens !== undefined) spec.contextTokens = contextTokens
  return Object.keys(spec).length ? Object.freeze(spec) : undefined
}

export function isSessionSlots(value: unknown): value is Record<string, SessionSlotView> {
  return isObject(value) && Object.entries(value).every(([slot, view]) => isSessionSlotView(view) && view.slot === slot)
}

function isSessionSlotView(value: unknown): value is SessionSlotView {
  if (!isObject(value)) return false
  if (!isSessionSlotId(value.slot) || (value.kind !== undefined && !isModelKind(value.kind))) return false
  if (value.source !== 'runtime' && value.source !== 'agent' && value.source !== 'session') return false
  if (typeof value.pinned !== 'boolean') return false
  if (value.description !== undefined && typeof value.description !== 'string') return false
  if (value.config !== undefined && !isObject(value.config)) return false
  return (value.settings === undefined || isObject(value.settings)) && isActiveModel(value)
}

// Ephemeral, non-persistent session status, budget, token & model telemetry for
// live observers. Never enters History or consumes port capacity.
export type TelemetryNotice = Readonly<{
  status: string
  budget: SessionBudget
  usage?: SessionUsage
  model?: ActiveModel
  config?: Readonly<Record<string, Value>>
  slots?: Readonly<Record<string, SessionSlotView>>
}>

const statuses: readonly string[] = sessionSummarySchema.properties.status.enum
const nonneg = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export function isTelemetryNotice(value: unknown): value is TelemetryNotice {
  if (!isObject(value) || typeof value.status !== 'string' || !statuses.includes(value.status) || !isObject(value.budget)) return false
  const b = value.budget
  if (!nonneg(b.limit) || !nonneg(b.used) || !nonneg(b.remaining)) return false
  if (value.usage !== undefined && !isSessionUsage(value.usage)) return false
  if (value.model !== undefined && !isActiveModel(value.model)) return false
  if (value.config !== undefined && !isObject(value.config)) return false
  return value.slots === undefined || isSessionSlots(value.slots)
}
