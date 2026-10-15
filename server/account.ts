import {immutable, record} from './protocol.ts'
import type {Json} from '../machine/memory/json.ts'
import {readMailDirectory, readMailActivity, type MailDirectory, type MailActivity} from '@berry/cloud-client/mailboxes'
import {readMachinePage, readHosting, readHostedMachine, readHostedAccount, type HostedAccount, type HostedMachine, type HostingOffer, type Machine} from '@berry/cloud-client/machines'

export const defaultCloud = {origin: 'https://billing.stage.strawberry.ai', applicationOrigin: 'https://app.stage.strawberry.ai'} as const
export const cloudServers = [{label: 'Berry Cloud', origin: defaultCloud.origin}, {label: 'Dev Cloud', origin: 'http://127.0.0.1:8788'}] as const

export type MailSettings = Readonly<{
  data: {directory: MailDirectory; machines: {id: string; kind: 'local' | 'hosted'}[]; thisMachineId: string; activity?: MailActivity} | null
  fresh: boolean; message: string; pending: {requestId: string; input: Record<string, Json>} | null
}>

export type HostingSettings = Readonly<{
  data: {profile: HostingOffer | null; machines: readonly Machine[]; next: string | null; selected: HostedMachine | null} | null
  fresh: boolean; message: string; pending: {accountId: string; requestId: string; input: Record<string, Json>} | null
}>

export type Purchase = {id: string; product: string; kind: string; offerRevision: string; phase: string; blocking: boolean; cancelRequested: boolean;
  fulfillment: {state: string} | null}
/** Credits are retail nano-USD; one displayed credit is one cent. */
export type Offer = {product: string; revision: string; offer: {kind: string; name: string; price: {amountMinor: string; currency: string; intervalMonths: number} | null;
  credits: string; services: string[]}}
export type Credits = {available: string; reserved: string; charged: string}
export type SubscriptionChange = {id: string; subscriptionId: string; expected: string; change: 'plan' | 'cancel' | 'keep'; priceId?: string}
export type Subscription = {id: string; status: string; expected: string; observedAt: string; offerRevision: string | null;
  product: string | null; kind: string | null; periodEnd: string | null; cancelAtPeriodEnd: boolean; manageable: boolean}
export type AccountClosure = {id: string; requestedAt: string; effectiveAt: string;
  phase: 'cancelling' | 'scheduled' | 'review' | 'closed' | 'withdrawn'; pendingCancellations: number}
export function readAccountClosure(value: unknown): AccountClosure | null {
  if (value === null) return null
  const row = record(value, 'account closure')
  if (typeof row.id !== 'string' || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.id)
    || !['requestedAt','effectiveAt'].every(key => typeof row[key] === 'string' && Number.isFinite(Date.parse(row[key] as string)))
    || !['cancelling','scheduled','review','closed','withdrawn'].includes(String(row.phase))
    || !Number.isSafeInteger(row.pendingCancellations) || Number(row.pendingCancellations) < 0 || Number(row.pendingCancellations) > 100)
    throw new Error('Invalid account closure observation')
  return immutable(row) as AccountClosure
}
export type Account = {contract: 'berry-cloud-account-v1'; origin: string; phase: string; message: string; busy: boolean;
  hosted?: HostedAccount;
  machineId?: string; server?: {version: number; origin: string; reopenRequired: boolean; choices: {label: string; origin: string}[]};
  access: {until: number} | null;
  // A saved, unexpired sign-in whose session is being confirmed in the background.
  verifying?: true;
  feedback?: 'info' | 'success' | 'error'; accountId?: string | null; email?: string | null; verifiedAt?: string | null; profile?: {name: string; email: string} | null;
  credits?: Credits | null;
  models?: {available: number; applied: number; reopenRequired: boolean; failure: string | null};
  periods?: {offerRevision: string; startsAt: string; endsAt: string}[];
  catalog?: {offers: Offer[]; checkout: {offerRevision: string; priceId: string}[]; next: string | null} | null;
  billing?: {mode: string | null; embedded?: boolean; portal?: boolean; purchases: Purchase[]; subscriptions?: Subscription[];
    closure?: AccountClosure | null;
    changes?: {id: string; subscriptionId: string; phase: string; detail: string | null}[]} | null;
  pendingSubscription?: SubscriptionChange | null;
  pendingPurchase?: {id: string; priceId: string} | null;
  mail?: MailSettings | null; hosting?: HostingSettings | null}

// The workspace gate consumes only a validated, bounded verification receipt.
// An unknown account protocol or malformed access value cannot admit a client.
export function readAccount(value: unknown): Account {
  const item = record(value, 'account observation')
  if (item.contract !== 'berry-cloud-account-v1' || typeof item.origin !== 'string' || typeof item.phase !== 'string'
    || typeof item.message !== 'string' || typeof item.busy !== 'boolean') throw new Error('Unsupported account observation')
  if (item.hosted !== undefined) {
    const hosted = readHostedAccount(item.hosted)
    if (hosted.origin !== item.origin || hosted.accountId !== item.accountId) throw new Error('Account observation differs from its hosted affinity')
  }
  if (item.access !== null) {
    const access = record(item.access, 'account access')
    if (!Number.isSafeInteger(access.until) || Number(access.until) <= 0 || typeof item.machineId !== 'string' || !item.machineId)
      throw new Error('Invalid account verification')
  }
  if (item.verifying !== undefined && (item.verifying !== true || item.access !== null || typeof item.machineId !== 'string' || !item.machineId))
    throw new Error('Invalid account verification')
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
  for (const key of ['accountId', 'machineId', 'email', 'verifiedAt']) if (item[key] != null && typeof item[key] !== 'string') throw new Error('Invalid account identity')
  if (item.feedback !== undefined && !['info', 'success', 'error'].includes(String(item.feedback))) throw new Error('Invalid account feedback')
  if (item.models !== undefined) {
    const models = record(item.models, 'account model status')
    if (![models.available, models.applied].every(value => Number.isSafeInteger(value) && Number(value) >= 0)
      || typeof models.reopenRequired !== 'boolean' || models.failure !== null && typeof models.failure !== 'string') throw new Error('Invalid account model status')
  }
  if (item.credits != null) {
    const credits = record(item.credits, 'account credits')
    if (!['available', 'reserved', 'charged'].every(key => typeof credits[key] === 'string' && /^(0|[1-9][0-9]{0,30})$/.test(credits[key] as string))) throw new Error('Invalid account credits')
  }
  if (item.periods !== undefined && (!Array.isArray(item.periods)
    || item.periods.some(value => !value || ['offerRevision', 'startsAt', 'endsAt'].some(field => typeof value[field] !== 'string')))) throw new Error('Invalid account periods')
  if (item.catalog != null) {
    const catalog = record(item.catalog, 'account catalog')
    if (!Array.isArray(catalog.offers) || !Array.isArray(catalog.checkout) || catalog.next !== null && typeof catalog.next !== 'string') throw new Error('Invalid account catalog')
    for (const value of catalog.offers) {
      const entry = record(value, 'account offer'), offer = record(entry.offer, 'account offer details')
      if (![entry.product, entry.revision, offer.kind, offer.name, offer.credits].every(value => typeof value === 'string')
        || !/^(0|[1-9][0-9]{0,30})$/.test(offer.credits as string) || !Array.isArray(offer.services)
        || offer.services.some(service => typeof service !== 'string')) throw new Error('Invalid account offer')
      if (offer.price !== null) {
        const price = record(offer.price, 'offer price')
        if (typeof price.amountMinor !== 'string' || typeof price.currency !== 'string' || !Number.isSafeInteger(price.intervalMonths)) throw new Error('Invalid offer price')
      }
    }
    if (catalog.checkout.some(item => !item || typeof item.offerRevision !== 'string' || typeof item.priceId !== 'string')) throw new Error('Invalid account checkout')
  }
  if (item.billing != null) {
    const billing = record(item.billing, 'account billing')
    if (billing.closure !== undefined) readAccountClosure(billing.closure)
    if (billing.mode !== null && typeof billing.mode !== 'string' || billing.embedded !== undefined && typeof billing.embedded !== 'boolean'
      || !Array.isArray(billing.purchases)) throw new Error('Invalid account billing')
    if (billing.portal !== undefined && typeof billing.portal !== 'boolean') throw new Error('Invalid billing management')
    if (billing.subscriptions !== undefined) {
      if (!Array.isArray(billing.subscriptions) || billing.subscriptions.length > 50) throw new Error('Invalid subscriptions')
      for (const value of billing.subscriptions) {
        const sub = record(value, 'subscription')
        if (!['id', 'status', 'expected', 'observedAt'].every(key => typeof sub[key] === 'string') ||
          !['offerRevision', 'product', 'kind', 'periodEnd'].every(key => sub[key] === null || typeof sub[key] === 'string') ||
          typeof sub.cancelAtPeriodEnd !== 'boolean' || typeof sub.manageable !== 'boolean') throw new Error('Invalid subscription')
      }
    }
    if (billing.changes !== undefined && (!Array.isArray(billing.changes) || billing.changes.length > 50 || billing.changes.some(value =>
      !value || !['id', 'subscriptionId', 'phase'].every(key => typeof value[key] === 'string') || value.detail !== null && typeof value.detail !== 'string'))) throw new Error('Invalid subscription changes')
    for (const value of billing.purchases) {
      const purchase = record(value, 'purchase')
      if (!['id', 'product', 'kind', 'offerRevision', 'phase'].every(key => typeof purchase[key] === 'string')
        || typeof purchase.blocking !== 'boolean' || typeof purchase.cancelRequested !== 'boolean'
        || purchase.fulfillment !== null && typeof record(purchase.fulfillment, 'fulfillment').state !== 'string') throw new Error('Invalid purchase')
    }
  }
  if (item.pendingSubscription != null) {
    const pending = record(item.pendingSubscription, 'pending subscription')
    if (!['id', 'subscriptionId', 'expected'].every(key => typeof pending[key] === 'string') || !['plan', 'cancel', 'keep'].includes(String(pending.change)) ||
      (pending.change === 'plan' ? typeof pending.priceId !== 'string' : pending.priceId !== undefined)) throw new Error('Invalid pending subscription')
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
      const directory = readMailDirectory(data.directory, item.accountId)
      if (data.activity !== undefined) {
        const activity = record(data.activity, 'mail activity')
        const mailbox = directory.mailboxes.find(mailbox => mailbox.id === activity.mailboxId)
        if (!mailbox) throw new Error('Mail activity requires its original mailbox')
        readMailActivity(activity, mailbox.id)
      }
    }
  }
  if (item.hosting != null) {
    const hosting = record(item.hosting, 'hosting settings')
    if (typeof hosting.fresh !== 'boolean' || typeof hosting.message !== 'string') throw new Error('Invalid hosting settings')
    if (hosting.pending !== null) {
      const pending = record(hosting.pending, 'pending hosting request')
      if (typeof pending.accountId !== 'string' || pending.accountId !== item.accountId || typeof pending.requestId !== 'string') throw new Error('Invalid hosting request identity')
      record(pending.input, 'hosting request input')
    }
    if (hosting.data !== null) {
      const data = record(hosting.data, 'hosting observation')
      if (typeof item.accountId !== 'string' || data.next !== null && typeof data.next !== 'string') throw new Error('Invalid hosting observation')
      readHosting({profile: data.profile})
      const machines = readMachinePage(data.machines, item.accountId)
      if (data.next !== null && data.next !== machines.at(-1)?.id) throw new Error('Invalid hosting page cursor')
      if (data.selected !== null) {
        const selected = record(data.selected, 'selected hosted machine')
        if (typeof selected.id !== 'string') throw new Error('Invalid hosted machine identity')
        readHostedMachine(selected, item.accountId, selected.id)
      }
    }
  }
  return immutable(item) as Account
}
