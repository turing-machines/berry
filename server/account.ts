import {immutable, record} from './protocol.ts'
import type {Json} from '../machine/memory/json.ts'
import {readMailDirectory, type MailDirectory} from '@berry/cloud-client/mailboxes'

export type MailSettings = Readonly<{
  data: {directory: MailDirectory; machines: {id: string; kind: 'local' | 'hosted'}[]; thisMachineId: string} | null
  fresh: boolean; message: string; pending: {requestId: string; input: Record<string, Json>} | null
}>

export type Purchase = {id: string; product: string; kind: string; offerRevision: string; phase: string; blocking: boolean; cancelRequested: boolean;
  fulfillment: {state: string} | null}
export type Offer = {product: string; revision: string; offer: {kind: string; name: string; price: {amountMinor: string; currency: string; intervalMonths: number} | null;
  grants: {meter: string; amount: string}[]}}
export type Account = {contract: 'berry-cloud-account-v1'; origin: string; phase: string; message: string; busy: boolean;
  machineId?: string; server?: {version: number; origin: string; reopenRequired: boolean; choices: {label: string; origin: string}[]};
  access: {until: number} | null;
  feedback?: 'info' | 'success' | 'error'; email?: string | null; verifiedAt?: string | null; profile?: {name: string; email: string} | null;
  quotas?: {unit: string; available: string; reserved: string; charged: string}[];
  models?: {available: number; applied: number; reopenRequired: boolean};
  periods?: {offerRevision: string; startsAt: string; endsAt: string}[];
  catalog?: {offers: Offer[]; meters: Record<string, {unit: string}>; checkout: {offerRevision: string; priceId: string}[]; next: string | null} | null;
  billing?: {mode: string | null; embedded?: boolean; purchases: Purchase[]} | null;
  pendingPurchase?: {id: string; priceId: string} | null;
  mail?: MailSettings | null}

// The workspace gate consumes only a validated, bounded verification receipt.
// An unknown account protocol or malformed access value cannot admit a client.
export function readAccount(value: unknown): Account {
  const item = record(value, 'account observation')
  if (item.contract !== 'berry-cloud-account-v1' || typeof item.origin !== 'string' || typeof item.phase !== 'string'
    || typeof item.message !== 'string' || typeof item.busy !== 'boolean') throw new Error('Unsupported account observation')
  if (item.access !== null) {
    const access = record(item.access, 'account access')
    if (!Number.isSafeInteger(access.until) || Number(access.until) <= 0 || typeof item.machineId !== 'string' || !item.machineId)
      throw new Error('Invalid account verification')
  }
  if (item.server !== undefined) {
    const server = record(item.server, 'Cloud server')
    if (!Number.isSafeInteger(server.version) || Number(server.version) < 0 || typeof server.origin !== 'string'
      || typeof server.reopenRequired !== 'boolean' || !Array.isArray(server.choices)
      || server.choices.some(choice => !choice || typeof choice.label !== 'string' || typeof choice.origin !== 'string')) throw new Error('Invalid Cloud server observation')
  }
  if (item.profile != null) {
    const profile = record(item.profile, 'account profile')
    if (typeof profile.name !== 'string' || typeof profile.email !== 'string') throw new Error('Invalid account profile')
  }
  for (const key of ['machineId', 'email', 'verifiedAt']) if (item[key] != null && typeof item[key] !== 'string') throw new Error('Invalid account identity')
  if (item.feedback !== undefined && !['info', 'success', 'error'].includes(String(item.feedback))) throw new Error('Invalid account feedback')
  if (item.models !== undefined) {
    const models = record(item.models, 'account model status')
    if (![models.available, models.applied].every(value => Number.isSafeInteger(value) && Number(value) >= 0)
      || typeof models.reopenRequired !== 'boolean') throw new Error('Invalid account model status')
  }
  for (const [key, fields] of [['quotas', ['unit', 'available', 'reserved', 'charged']], ['periods', ['offerRevision', 'startsAt', 'endsAt']]] as const) {
    const values = item[key]
    if (values !== undefined && (!Array.isArray(values) || values.some(value => !value || fields.some(field => typeof value[field] !== 'string')))) throw new Error('Invalid account balances')
  }
  if (item.catalog != null) {
    const catalog = record(item.catalog, 'account catalog')
    if (!Array.isArray(catalog.offers) || !Array.isArray(catalog.checkout) || catalog.next !== null && typeof catalog.next !== 'string') throw new Error('Invalid account catalog')
    const meters = record(catalog.meters, 'account meters')
    for (const meter of Object.values(meters)) if (typeof record(meter, 'meter').unit !== 'string') throw new Error('Invalid meter unit')
    for (const value of catalog.offers) {
      const entry = record(value, 'account offer'), offer = record(entry.offer, 'account offer details')
      if (![entry.product, entry.revision, offer.kind, offer.name].every(value => typeof value === 'string') || !Array.isArray(offer.grants)
        || offer.grants.some(grant => !grant || typeof grant.meter !== 'string' || typeof grant.amount !== 'string')) throw new Error('Invalid account offer')
      if (offer.price !== null) {
        const price = record(offer.price, 'offer price')
        if (typeof price.amountMinor !== 'string' || typeof price.currency !== 'string' || !Number.isSafeInteger(price.intervalMonths)) throw new Error('Invalid offer price')
      }
    }
    if (catalog.checkout.some(item => !item || typeof item.offerRevision !== 'string' || typeof item.priceId !== 'string')) throw new Error('Invalid account checkout')
  }
  if (item.billing != null) {
    const billing = record(item.billing, 'account billing')
    if (billing.mode !== null && typeof billing.mode !== 'string' || billing.embedded !== undefined && typeof billing.embedded !== 'boolean'
      || !Array.isArray(billing.purchases)) throw new Error('Invalid account billing')
    for (const value of billing.purchases) {
      const purchase = record(value, 'purchase')
      if (!['id', 'product', 'kind', 'offerRevision', 'phase'].every(key => typeof purchase[key] === 'string')
        || typeof purchase.blocking !== 'boolean' || typeof purchase.cancelRequested !== 'boolean'
        || purchase.fulfillment !== null && typeof record(purchase.fulfillment, 'fulfillment').state !== 'string') throw new Error('Invalid purchase')
    }
  }
  if (item.pendingPurchase != null) {
    const pending = record(item.pendingPurchase, 'pending purchase')
    if (typeof pending.id !== 'string' || typeof pending.priceId !== 'string') throw new Error('Invalid pending purchase')
  }
  if (item.mail != null) {
    const mail = record(item.mail, 'mail settings')
    if (typeof mail.fresh !== 'boolean' || typeof mail.message !== 'string') throw new Error('Invalid mail settings')
    if (mail.pending !== null) {
      const pending = record(mail.pending, 'pending mail request')
      if (typeof pending.requestId !== 'string') throw new Error('Invalid mail request identity')
      record(pending.input, 'mail request input')
    }
    if (mail.data !== null) {
      const data = record(mail.data, 'mail directory')
      if (typeof data.thisMachineId !== 'string' || !Array.isArray(data.machines)
        || data.machines.some(machine => !machine || typeof machine.id !== 'string' || !['local', 'hosted'].includes(machine.kind))
        || typeof item.accountId !== 'string') throw new Error('Invalid mail directory')
      readMailDirectory(data.directory, item.accountId)
    }
  }
  return immutable(item) as Account
}
