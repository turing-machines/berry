import {utf8Length} from '../../../utils/utf8.ts'
import type { Json } from '../../../machine/memory/value.ts'
import { readSurface, type SurfaceReference } from '../../../machine/ui/content.ts'
import { hasKeys, isObject } from '../../../utils/object.ts'
import {immutable} from '../../../server/protocol.ts'

export type UIReceipt = {interactionId: string; executionId: string} | {refused: string}
export type UIRequest = {requestId: string; action: string; input: Json; receipt?: UIReceipt}
export interface UIStorage {
  // Atomic across all views/tabs of this client. A failed write must not dispatch.
  change(key: string, update: (saved: string | null) => string): Promise<string>
}
export type UIScope = {machineId: string; generation: number; source: SurfaceReference}
const requestId = (value: unknown): value is string => typeof value === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(value)
const same = (a: unknown, b: unknown) => JSON.stringify(immutable(a)) === JSON.stringify(immutable(b))
function receipt(value: unknown): UIReceipt {
  if (isObject(value) && (hasKeys(value, ['refused']) && typeof value.refused === 'string'
    || hasKeys(value, ['interactionId', 'executionId']) && typeof value.interactionId === 'string' && typeof value.executionId === 'string')) return value as UIReceipt
  throw new Error('Invalid UI acknowledgement; keep the pending request')
}
function input(value: unknown): Json {
  const held = immutable(value) as Json
  // JSON shape and snapshots belong to the shared codec. This owner only
  // narrows the nesting allowance for its UI command profile.
  const bound = (item: Json, depth: number): void => {
    if (depth > 64) throw new Error('UI input is too deeply nested')
    if (item !== null && typeof item === 'object') for (const child of Object.values(item)) bound(child, depth + 1)
  }
  bound(held, 0)
  return held
}
function request(value: unknown): UIRequest {
  if (!isObject(value) || !hasKeys(value, ['requestId', 'action', 'input', ...(value.receipt === undefined ? [] : ['receipt'])])
    || !requestId(value.requestId) || typeof value.action !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(value.action)) throw new Error('Invalid saved UI request')
  const held = input(value.input)
  if (utf8Length(JSON.stringify(held)) > 65536) throw new Error('UI input exceeds 64 KiB')
  return {requestId: value.requestId, action: value.action, input: held, ...(value.receipt === undefined ? {} : {receipt: receipt(value.receipt)})}
}

// Pending delivery is client state, separate from machine admission and domain
// data. Opening/listing never submits; recovery is an explicit retry of a record.
export class UIOutbox {
  readonly #storage: UIStorage
  readonly #scope: UIScope
  readonly #key: string
  readonly #send: (command: Json) => Promise<unknown>
  // The host retains queued draft writes when a virtual row's frame disappears.
  // Versions still come from the one machine draft owner; concurrent views may
  // conflict, and a failed write never silently rebases over another editor.
  readonly #drafts = new Map<string, Promise<Json>>()
  constructor(storage: UIStorage, scope: UIScope, send: (command: Json) => Promise<unknown>) {
    if (!scope.machineId || !Number.isSafeInteger(scope.generation) || scope.generation < 0) throw new Error('Invalid UI machine scope')
    this.#scope = {...scope, source: Object.freeze({...readSurface(scope.source)})}
    this.#key = JSON.stringify([scope.machineId, scope.generation, scope.source.surface, scope.source.revision])
    this.#storage = storage; this.#send = send
  }
  async #change(update: (items: UIRequest[]) => UIRequest[]): Promise<UIRequest[]> {
    const saved = await this.#storage.change(this.#key, raw => {
      const data: unknown = raw === null ? [] : JSON.parse(raw)
      if (!Array.isArray(data) || data.length > 128) throw new Error('Invalid UI outbox; retained requests were not changed')
      const items = data.map(request)
      if (new Set(items.map(item => item.requestId)).size !== items.length) throw new Error('Duplicate saved UI request')
      const next = update(items), encoded = JSON.stringify(next)
      if (next.length > 128 || utf8Length(encoded) > 1048576) throw new Error('UI outbox capacity reached; inspect pending results first')
      return encoded
    })
    return JSON.parse(saved) as UIRequest[]
  }
  list(): Promise<UIRequest[]> { return this.#change(items => items) }
  async submit(action: string, value: Json, id: string): Promise<UIReceipt> {
    const proposed = request({requestId: id, action, input: value})
    await this.#change(items => {
      const prior = items.find(item => item.requestId === id)
      if (!prior) return [...items, proposed]
      if (!same([prior.action, prior.input], [proposed.action, proposed.input])) throw new Error('UI request identity already has different input')
      return items
    })
    return this.retry(id)
  }
  async #get(id: string): Promise<UIRequest> {
    const found = (await this.list()).find(item => item.requestId === id)
    if (!found) throw new Error('Unknown pending UI request')
    return found
  }
  async retry(id: string): Promise<UIReceipt> {
    const item = await this.#get(id)
    if (item.receipt) return item.receipt
    const result = receipt(await this.#send({operation: 'act', ...this.#scope, action: item.action, input: item.input, requestId: item.requestId}))
    await this.#change(items => items.map(current => {
      if (current.requestId !== id) return current
      if (current.receipt && !same(current.receipt, result)) throw new Error('Conflicting UI acknowledgements')
      return {...current, receipt: result}
    }))
    return result
  }
  async inspect(id: string): Promise<Json> {
    const item = await this.#get(id)
    if (!item.receipt) throw new Error('Delivery is unconfirmed; retry this request to recover its acknowledgement')
    if ('refused' in item.receipt) return item.receipt
    const result = await this.#send({operation: 'inspect', ...this.#scope, interactionId: item.receipt.interactionId})
    if (!isObject(result) || result.interactionId !== item.receipt.interactionId || result.executionId !== item.receipt.executionId || !Object.hasOwn(result, 'outcome')
      || result.outcome !== null && (!isObject(result.outcome) || !['completed', 'failed', 'cancelled', 'deadline', 'unknown'].includes(String(result.outcome.status)) || !Object.hasOwn(result.outcome, 'content'))) throw new Error('Invalid UI result')
    return result as Json
  }
  async acknowledge(id: string): Promise<void> {
    const observed = await this.inspect(id)
    if (!isObject(observed) || !('refused' in observed) && !observed.outcome) throw new Error('UI work is pending; keep its request')
    await this.#change(items => items.filter(item => item.requestId !== id))
  }
  // The HTML bridge has only these operations over its host-selected source.
  async handle(value: unknown): Promise<Json> {
    if (!isObject(value)) throw new Error('Invalid UI bridge request')
    if (typeof value.name === 'string' && (
      value.operation === 'read_draft' && hasKeys(value, ['operation', 'name'])
      || value.operation === 'write_draft' && hasKeys(value, ['operation', 'name', 'version', 'value']) && Number.isSafeInteger(value.version)
      || value.operation === 'save_draft' && hasKeys(value, ['operation', 'name', 'value']))) {
      const command = input(value) as Record<string, Json>, name = value.name
      if (!this.#drafts.has(name) && this.#drafts.size >= 32) throw new Error('UI draft key allowance exhausted')
      const previous = this.#drafts.get(name)
      if (value.operation === 'save_draft' && !previous) throw new Error('Read the UI draft before editing it')
      const result = (value.operation === 'read_draft' ? previous?.catch(() => undefined) ?? Promise.resolve() : previous ?? Promise.resolve()).then(async saved => {
        let outgoing = command
        if (command.operation === 'save_draft') {
          if (!isObject(saved) || typeof saved.version !== 'number' || !Number.isSafeInteger(saved.version)) throw new Error('Invalid UI draft version')
          outgoing = {...command, operation: 'write_draft', version: saved.version}
        }
        return input(await this.#send({...outgoing, ...this.#scope}))
      })
      this.#drafts.set(name, result)
      return result
    }
    if (value.operation === 'ag_ui' && hasKeys(value, ['operation'], ['executionId', 'after'])
      && (value.executionId === undefined || typeof value.executionId === 'string')
      && (value.after === undefined || Number.isSafeInteger(value.after) && Number(value.after) >= 0)) {
      return input(await this.#send({...input(value) as Record<string, Json>, ...this.#scope}))
    }
    if (value.operation === 'interactions' && hasKeys(value, ['operation', 'after']) && typeof value.after === 'string'
      || value.operation === 'inspect_interaction' && hasKeys(value, ['operation', 'interactionId']) && typeof value.interactionId === 'string') {
      const command = {...input(value) as Record<string, Json>, ...(value.operation === 'inspect_interaction' ? {operation: 'inspect'} : {})}
      return input(await this.#send({...command, ...this.#scope}))
    }
    if (value.operation === 'pending' && hasKeys(value, ['operation'])) return this.list()
    if (value.operation === 'submit' && hasKeys(value, ['operation', 'action', 'input', 'requestId'])) {
      const item = request({action: value.action, input: value.input, requestId: value.requestId})
      return this.submit(item.action, item.input, item.requestId)
    }
    if (hasKeys(value, ['operation', 'requestId']) && requestId(value.requestId)) {
      if (value.operation === 'retry') return this.retry(value.requestId)
      if (value.operation === 'inspect') return this.inspect(value.requestId)
      if (value.operation === 'acknowledge') { await this.acknowledge(value.requestId); return {acknowledged: true} }
    }
    throw new Error('Unknown UI bridge operation')
  }
}
