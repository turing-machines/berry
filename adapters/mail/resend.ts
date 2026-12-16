import {Content} from '../../runtime/memory/content.ts'
import type {Value} from '../../runtime/memory/value.ts'
import type {Outcome} from '../../runtime/control/outcome.ts'
import {isObject} from '../../utils/object.ts'
import {mailAddress} from '../../utils/email.ts'
import {PublicHttp, type WebReader} from '../http/client.ts'
import {Mailbox, type MailSubmission, type MailContext} from './mailbox.ts'
import {mailContent} from './content.ts'

export type ResendAccount = Readonly<{id: string; address: string; secret: string; webhook?: string}>
type Access = Readonly<{revision: string; read(signal: AbortSignal): Promise<string>}>
const emailBytes = 40_000_000, attachmentBytes = Math.floor(emailBytes / 4) * 3
const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)
const attachmentLimits = Object.freeze({maximumCount: 10, maximumBytes: attachmentBytes})

// No request can leave this adapter until the selected credential is usable.
class UnavailableCredential extends Error {
  constructor() {super('Selected mail credential changed or is unavailable')}
}

class ProviderStatus extends Error {
  readonly status: number
  constructor(status: number) {super('Mail provider returned HTTP ' + status); this.status = status}
}

// Only authenticated webhook envelopes select received mail. A send with a
// lost reply has no provider ID to look up and cannot be submitted again.
export class ResendMailbox extends Mailbox {
  override readonly sender = this
  declare readonly inbox?: this
  readonly limits = {maximumRecipients: 20, maximumRecipientsPerField: 10, maximumSubjectCharacters: 500,
    maximumTextBytes: 262144, attachments: attachmentLimits}
  readonly configuration: ResendAccount
  readonly #access: Access
  readonly #http: WebReader

  constructor(account: ResendAccount, access: Access, http: WebReader = new PublicHttp()) {
    if (!isObject(account) || Object.keys(account).some(key => !['id', 'address', 'secret', 'webhook'].includes(key))
      || !validId(account.id) || !mailAddress(account.address) || typeof account.secret !== 'string' || !account.secret
      || account.webhook !== undefined && !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(account.webhook))
      throw new Error('Select a Resend mailbox, address, credential and optional webhook')
    const id = new Content({provider: 'resend', account}, 8192).ref
    // The configured route is stable, but a new BYOK key cannot attest that
    // it serves the same upstream inbox or continue its pending deliveries.
    super({package: 'resend', id, identity: new Content({mailbox: id, credential: access.revision}, 8192).ref}, account.address, 'resend')
    this.configuration = Object.freeze({...account})
    this.#access = access
    this.#http = http
    if (account.webhook) this.inbox = this
  }

  async status(receipt: Value, signal: AbortSignal): Promise<Value> {
    if (!isObject(receipt) || !validId(receipt.id)) throw new Error('Select the original Resend receipt')
    const value = await this.#call('/emails/' + receipt.id, signal)
    if (!isObject(value) || value.id !== receipt.id || value.from !== this.address) throw new Error('Mail receipt belongs to another sender')
    const delivery = typeof value.last_event === 'string' && ['delivered', 'delivery_delayed', 'bounced', 'failed', 'suppressed', 'complained'].includes(value.last_event) ? value.last_event : 'unconfirmed'
    return {id: receipt.id, delivery}
  }

  async send(letter: MailSubmission, ctx: MailContext): Promise<Outcome> {
    const operationId = new Content({mailbox: this.id, callId: ctx.id}, 8192).ref
    const attachments = (letter.attachments ?? []).map(part => ({filename: part.filename, content: part.raw}))
    if (attachments.reduce((size, file) => size + file.content.length, Buffer.byteLength(letter.text)) > emailBytes)
      return {status: 'failed', value: {accepted: false, error: 'Encoded letter exceeds the provider limit'}}
    const body: Value = {from: this.address, to: letter.to, subject: letter.subject, text: letter.text,
      ...(letter.cc && {cc: letter.cc}), ...(letter.inReplyTo && {headers: {'In-Reply-To': letter.inReplyTo, References: letter.inReplyTo}}),
      ...(attachments.length && {attachments})}
    try {
      const result = await this.#call('/emails', ctx.signal, body, operationId)
      if (isObject(result) && validId(result.id)) return {status: 'completed', value: {id: result.id, operationId,
        from: this.address, accepted: true, delivery: 'unconfirmed'}}
    } catch (error) {
      ctx.signal.throwIfAborted()
      if (error instanceof UnavailableCredential || error instanceof ProviderStatus && [400, 401, 403, 404, 413, 422, 429].includes(error.status))
        return {status: 'failed', value: {operationId, accepted: false, error: error.message}}
    }
    return {status: 'unknown', value: {operationId}}
  }

  async scan(boundary: string | undefined, signal: AbortSignal): Promise<{ids: string[]; cursor: string | null}> {
    signal.throwIfAborted()
    if (!this.inbox) throw new Error('Receiving requires a configured Resend webhook event source; no provider request was dispatched')
    if (boundary !== undefined && !validId(boundary)) throw new Error('Invalid mail event coverage boundary')
    let pageAfter: string | undefined, newest: string | undefined, found = false, complete = false
    const unseen: string[] = [], visited = new Set<string>()
    for (let page = 0; page < 10; page++) {
      signal.throwIfAborted()
      const listing = await this.#list(pageAfter, signal)
      newest ??= listing.ids[0]
      for (const id of listing.ids) {
        if (visited.has(id)) throw new Error('Mail discovery repeated a message ID; no coverage cursor was advanced')
        visited.add(id)
        if (id === boundary) {found = true; break}
        unseen.push(id)
      }
      if (found || !listing.more) {complete = true; break}
      pageAfter = listing.ids.at(-1)!
    }
    if (!complete || boundary && !found) throw new Error('Inbox coverage is incomplete: scan exceeds 500 messages or the previous boundary is no longer retained by the provider. No new input was dispatched or cursor advanced. Inspect provider retention and choose an explicit new recipient/boundary.')
    return {ids: unseen.reverse(), cursor: newest ?? boundary ?? null}
  }

  async #list(after: string | undefined, signal: AbortSignal): Promise<{ids: string[]; more: boolean}> {
    if (after !== undefined && !validId(after)) throw new Error('Invalid mail pagination cursor')
    const result = await this.#call('/webhooks/' + this.configuration.webhook + '/events?limit=50' + (after ? '&after=' + encodeURIComponent(after) : ''), signal)
    if (!isObject(result) || !Array.isArray(result.data) || result.data.length > 50 || typeof result.has_more !== 'boolean'
      || result.data.some(item => !isObject(item) || !validId(item.id))) throw new Error('Invalid mail listing; no cursor was advanced')
    const ids = result.data.map(item => (item as {id: string}).id)
    if (new Set(ids).size !== ids.length || result.has_more && !ids.length) throw new Error('Mail listing repeats IDs or has an empty continuing page')
    return {ids, more: result.has_more}
  }

  async read(eventId: string, signal: AbortSignal): Promise<Value> {
    signal.throwIfAborted()
    if (!this.inbox) throw new Error('Receiving requires a configured Resend webhook event source; no provider request was dispatched')
    if (!validId(eventId)) throw new Error('Invalid received mail event ID')
    const event = await this.#call('/webhooks/' + this.configuration.webhook + '/events/' + eventId, signal)
    if (!isObject(event) || event.id !== eventId || typeof event.type !== 'string' || !isObject(event.payload)
      || event.payload.type !== event.type) throw new Error('Invalid mail event; nothing was acknowledged')
    if (event.type !== 'email.received') return null
    const envelope = event.payload.data
    if (!isObject(envelope) || !validId(envelope.email_id) || !Array.isArray(envelope.to) || !envelope.to.length
      || envelope.to.some(value => !mailAddress(value))) throw new Error('Invalid received mail envelope; nothing was acknowledged')
    if (!envelope.to.includes(this.configuration.address)) return null
    const id = envelope.email_id
    const value = await this.#call('/emails/receiving/' + id + '?html_format=cid', signal)
    if (!isObject(value) || value.id !== id || !Array.isArray(value.to) || typeof value.from !== 'string'
      || typeof value.subject !== 'string' || !Array.isArray(value.attachments)) throw new Error('Invalid received mail; nothing was acknowledged')
    // The authenticated event selects access before fetching content. Header To,
    // Cc, Bcc and Received are message evidence, never recipient authority.
    const metadata: Record<string, Value> = {}
    // Preserve original message fields, including both bodies and headers.
    // Expiring provider download capabilities do not become message identity.
    for (const key of ['id', 'from', 'to', 'cc', 'bcc', 'reply_to', 'subject', 'text', 'html', 'html_format', 'headers',
      'message_id', 'created_at', 'received_for', 'authentication']) if (value[key] !== undefined) metadata[key] = value[key]!
    let total = 0
    const attachments: Value[] = []
    for (const item of value.attachments) {
      if (!isObject(item) || !validId(item.id) || typeof item.filename !== 'string' || typeof item.content_type !== 'string'
        || !Number.isSafeInteger(item.size) || Number(item.size) < 0) throw new Error('Invalid received attachment metadata')
      if (attachments.length >= attachmentLimits.maximumCount || total + Number(item.size) > attachmentBytes) {
        attachments.push({id: item.id, filename: item.filename, mediaType: item.content_type, size: Number(item.size),
          attached: false, reason: 'Attachment exceeds the provider allowance'})
        continue
      }
      const download = await this.#call('/emails/receiving/' + id + '/attachments/' + item.id, signal)
      if (!isObject(download) || typeof download.download_url !== 'string' || !download.download_url.startsWith('https://')) throw new Error('Received attachment has no HTTPS download capability')
      const response = await this.#http.read(download.download_url, Math.max(1, Number(item.size)), signal, {redirects: false})
      if (response.status !== 200 || response.bytes.length !== item.size) throw new Error('Attachment download did not match its complete declared size; input was not admitted')
      total += response.bytes.length
      attachments.push({id: item.id, filename: item.filename, mediaType: item.content_type, raw: response.bytes.toString('base64'), attached: true})
    }
    return mailContent({...metadata, attachments, event: eventId, mailbox: this.id, receivedFor: this.configuration.address,
      trust: 'external-correspondence'})
  }


  async #call(path: string, signal: AbortSignal, body?: Value, id?: string): Promise<Value> {
    signal = AbortSignal.any([signal, AbortSignal.timeout(30000)])
    let secret: string
    try {secret = await this.#access.read(signal)}
    catch {signal.throwIfAborted(); throw new UnavailableCredential()}
    signal.throwIfAborted()
    if (!secret || /[\r\n\0]/.test(secret)) throw new UnavailableCredential()
    const response = await this.#http.read('https://api.resend.com' + path, 1048576, signal, {method: body === undefined ? 'GET' : 'POST', redirects: false,
      headers: {Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json', ...(id && {'Idempotency-Key': id})},
      ...(body !== undefined && {body: JSON.stringify(body)})})
    if (response.status < 200 || response.status >= 300) throw new ProviderStatus(response.status)
    const text = response.bytes.toString('utf8')
    if (text.includes(secret)) throw new Error('Mail provider response withheld')
    return JSON.parse(text) as Value
  }
}
