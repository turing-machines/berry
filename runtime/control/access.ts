import {receiptSchema, type Receipt} from '../history/receipt.ts'
import {address, name, nameSchema} from '../history/name.ts'
import type {Value} from '../memory/value.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {InvalidCallInput} from '../linking/invalid-call-input.ts'
import {forkModes} from './session/summary.ts'
import {isSessionSlotId} from './call/telemetry.ts'

// Storage attachment and execution durability are independent. A caller opts
// into session recovery while the embedding owner sets authority and deadline.
// sendTo names the independent session inputs delegated at admission. It grants
// delivery only. Discovery, observation and lifetime control have their own owners.
export type Access = Readonly<{scope?: string; creator?: string; sendTo?: readonly string[]; permissions: readonly string[]; deadline: number; calls?: number; weight?: number; id?: string; persist?: boolean; recordWorkspace?: true; title?: string; manageSessions?: true}>

// Refuse unknown options at the embedding boundary before they can silently change durability.
export function checkAccessFields(access: Access) {
  if (!hasKeys(access, ['permissions', 'deadline'], ['scope', 'creator', 'sendTo', 'calls', 'weight', 'id', 'persist', 'recordWorkspace', 'title', 'manageSessions']))
    throw new InvalidCallInput('Invalid session access fields')
}

// Each action owns the spellings used by the scoped client and by routine imports.
function sessionAction<Verb extends string, Subject extends 'Session' | 'Sessions'>(verb: Verb, subject: Subject) {
  return {method: `${verb}${subject}`, tool: `session_${verb}`} as const
}
export const startSession = sessionAction('start', 'Session')
export const forkSession = sessionAction('fork', 'Session')
export const configureSession = sessionAction('configure', 'Session')
export const stopSession = sessionAction('stop', 'Session')
export const deleteSession = sessionAction('delete', 'Session')
export const sendSession = sessionAction('send', 'Session')
export const waitSession = sessionAction('wait', 'Session')
export const renameSession = sessionAction('rename', 'Session')
export const readSession = sessionAction('read', 'Session')
export const listSessions = sessionAction('list', 'Sessions')

function historyAction<Verb extends string, Subject extends string>(verb: Verb, subject: Subject) {
  return {method: `${verb}${subject}`, tool: `history_${verb}_${subject.toLowerCase() as Lowercase<Subject>}`} as const
}
export const readEntries = historyAction('read', 'Entries')
export const searchEntries = historyAction('search', 'Entries')
export const readValue = historyAction('read', 'Value')

type StartModelOverride = Readonly<{
  provider?: string
  model?: string
  config?: Readonly<Record<string, Value>>
}>

export type StartSession<Files = never> = Readonly<{files?: Files | undefined; binding: string; input: Value; requestId: string; models?: Readonly<Record<string, StartModelOverride>>}> & Partial<Pick<Access, 'deadline' | 'title' | 'persist' | 'recordWorkspace' | 'permissions' | 'sendTo'>>
export type ForkSession = Pick<StartSession, 'requestId' | 'deadline' | 'title' | 'permissions' | 'models'> & Readonly<{
  position: string
  mode: typeof forkModes[number]
  binding?: string
  allowEffects?: true
}>
export type ForkPoint = Pick<ForkSession, 'position' | 'mode' | 'allowEffects'> & Readonly<{session: string}>
export type SessionOrigin = ForkPoint & Readonly<{revision: number; call: string}>
export type Admission = Readonly<{sessionId: string; receipt: Receipt}>
export const admissionFields = {sessionId: nameSchema, receipt: receiptSchema} as const

// The attachment belongs to the embedding host. Callers receive the same
// accepted identity and receipt whether the session is resident or retained.
export function admissionRecord({sessionId, receipt}: Admission): Admission {return {sessionId, receipt}}

export type SessionInput<Files = never> = Readonly<{files?: Files | undefined; value: Value; requestId: string; thread?: string}>

function checkRequestId(value: unknown) {
  try {name(value)}
  catch (cause) {throw new InvalidCallInput('Invalid requestId. ' + nameSchema.description, {cause})}
}

export function startSessionCommand(command: unknown): StartSession {
  if (!isObject(command) || !hasKeys(command, ['binding', 'input', 'requestId'], ['deadline', 'title', 'persist', 'recordWorkspace', 'permissions', 'sendTo', 'models']))
    throw new InvalidCallInput('Supply binding, input and requestId. Optional fields are deadline, title, persist, recordWorkspace, permissions, sendTo and models.')
  checkRequestId(command.requestId)
  if (typeof command.binding !== 'string') throw new InvalidCallInput('Supply binding as a string.')
  if (command.deadline !== undefined && typeof command.deadline !== 'number')
    throw new InvalidCallInput('Supply deadline as a Unix timestamp in milliseconds.')
  if (command.persist !== undefined && typeof command.persist !== 'boolean')
    throw new InvalidCallInput('Set persist to true or false.')
  if (command.recordWorkspace !== undefined && (command.recordWorkspace !== true || command.persist === false))
    throw new InvalidCallInput('Recording requires a persistent session.')
  if (command.sendTo !== undefined && (!Array.isArray(command.sendTo) || command.sendTo.some(id => typeof id !== 'string' || !id)))
    throw new InvalidCallInput('Supply sendTo as an array of nonempty session IDs.')
  if (command.permissions !== undefined && (!Array.isArray(command.permissions) || command.permissions.some(id => typeof id !== 'string')))
    throw new InvalidCallInput('Supply permissions as an array of binding names.')
  if (command.models !== undefined) {
    if (!isObject(command.models)) throw new InvalidCallInput('Supply models as an object keyed by model slot.')
    for (const [slot, override] of Object.entries(command.models)) {
      if (!isObject(override)) throw new InvalidCallInput('Supply a model slot override as an object.')
      const {config, ...choice} = override
      sessionModelUpdate({slot, config, model: Object.keys(choice).length ? choice : undefined})
    }
  }
  return command as StartSession
}

export function validForkOptions(value: Record<string, unknown>) {
  return forkModes.some(mode => value.mode === mode) && typeof value.position === 'string' && value.position.length > 0
    && (value.allowEffects === undefined || value.allowEffects === true)
}

export function forkSessionCommand(source: string, command: unknown) {
  if (!isObject(command) || !hasKeys(command, ['position', 'mode', 'requestId'], ['binding', 'allowEffects', 'title', 'deadline', 'permissions', 'models'])
    || !validForkOptions(command))
    throw new InvalidCallInput('Supply a session history position, mode (continue or call) and requestId. Only grant allowEffects explicitly.')
  checkRequestId(command.requestId)
  const {position, mode, allowEffects, ...options} = command as ForkSession
  const point: ForkPoint = {session: name(source), position, mode, ...(allowEffects && {allowEffects})}
  return {point, options}
}

export function sessionModelUpdate(args: Record<string, unknown>) {
  const {slot, model, config} = args
  if (!hasKeys(args, [], ['slot', 'model', 'config']) || (model === undefined && config === undefined))
    throw new InvalidCallInput('Expected model and/or config update')
  if (slot !== undefined && !isSessionSlotId(slot)) throw new InvalidCallInput('Invalid model slot name')
  if (config !== undefined && !isObject(config)) throw new InvalidCallInput('Expected a config object')
  const update = {...(slot !== undefined && {slot}), ...(config && {config: config as Record<string, Value>})}
  if (model === undefined) return update
  if (model === null) return {...update, model}
  if (!isObject(model) || !hasKeys(model, ['model'], ['provider'])
    || typeof model.model !== 'string' || !model.model.trim()
    || model.provider !== undefined && (typeof model.provider !== 'string' || !model.provider.trim()))
    throw new InvalidCallInput('Expected model name and optional provider, or null to reset')
  return {...update, model: {model: model.model.trim(), ...(model.provider !== undefined && {provider: model.provider.trim()})}}
}

export function sessionInput(command: unknown): SessionInput {
  if (!isObject(command) || !hasKeys(command, ['value', 'requestId'], ['thread']))
    throw new InvalidCallInput('Supply the input message in value and a string requestId. Reuse that ID only for the same message.')
  checkRequestId(command.requestId)
  if (command.thread !== undefined) {
    try {address(command.thread)}
    catch (cause) {throw new InvalidCallInput('Supply a valid thread address.', {cause})}
  }
  return command as SessionInput
}
