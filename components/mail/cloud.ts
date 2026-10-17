import {setTimeout as delay} from 'node:timers/promises'
import {GatewayClient, GatewayFailure, type ChatSubmission} from '@berry/cloud-client/gateway'
import type {Mailbox, MailboxAccess, MailProfile} from '@berry/cloud-client/mailboxes'
import {MailResource, type MailConfiguration, type MailSender, type MailInbox, type MailSendLimits, type Letter} from '../../machine/mail.ts'
import type {Content} from '../../machine/ports/content.ts'
import {address, type Json} from '../../machine/memory/value.ts'
import {Refusal} from '../../adapters/workspace/workspace.ts'

const operationId = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const parsed = (body: Uint8Array): Json => {try {return JSON.parse(Buffer.from(body).toString()) as Json} catch {return null}}

/** One account-owned mailbox, with the original connection scope and profile. */
export class CloudMailResource extends MailResource implements MailSender, MailInbox {
  readonly configuration: MailConfiguration
  readonly version: string
  readonly cursorScope: string
  readonly sender: MailSender | undefined
  readonly inbox: MailInbox | undefined
  get sending(): MailSendLimits {
    if (!this.sender || !this.#profile) throw new Refusal('Cloud sending is unavailable for this resource')
    return Object.freeze({maximumTextBytes: this.#profile.maximumTextBytes, maximumRecipients: this.#profile.maximumRecipients,
      maximumRecipientsPerField: this.#profile.maximumRecipients, maximumSubjectCharacters: 998, attachments: null})
  }
  readonly receiving = Object.freeze({routing: 'Account mailbox authorized by Berry Cloud from verified delivery envelopes.',
    cursor: 'Opaque Cloud cursor returned by receive for this mailbox; never a message ID.',
    readId: 'Message ID returned by receive for this mailbox.', attachments: null})
  readonly #client: GatewayClient
  readonly #box: Mailbox
  readonly #profile: MailProfile | undefined
  readonly #stop = new AbortController()
  constructor(component: string, connection: string, box: Mailbox, access: MailboxAccess, profile: MailProfile | undefined, receiving: boolean, client: GatewayClient) {
    super(component, box.id, address({implementation: 'cloud-mail-v1', connection, mailboxId: box.id}))
    this.configuration = Object.freeze({id: box.id, provider: 'berry-cloud', address: box.address})
    this.version = address({implementation: 'cloud-mail-v2', identity: this.identity, address: box.address, mode: access.mode, profile: profile ?? null, receiving})
    this.cursorScope = address({implementation: 'cloud-mail-v1', connection, mailboxId: box.id})
    this.#box = box; this.#profile = profile; this.#client = client
    this.sender = profile && ['send', 'read-send'].includes(access.mode) ? this : undefined
    this.inbox = receiving && ['read', 'read-send'].includes(access.mode) ? this : undefined
  }
  async close() {this.#stop.abort()}
  async send(letter: Letter, callId: string, signal: AbortSignal): Promise<Json> {
    signal = AbortSignal.any([signal, this.#stop.signal]); signal.throwIfAborted()
    if (!this.sender || !this.#profile) throw new Refusal('Cloud send access or its funded mail service is unavailable; refresh account access and reopen the machine')
    if (letter.attachments?.length) throw new Refusal('This Cloud mail profile sends plain text without attachments. Nothing was submitted.')
    if (typeof letter.text !== 'string' || Buffer.byteLength(letter.text) > this.#profile.maximumTextBytes
      || !Array.isArray(letter.to) || !letter.to.length || letter.cc !== undefined && !Array.isArray(letter.cc)
      || letter.to.length + (letter.cc?.length ?? 0) > this.#profile.maximumRecipients) throw new Refusal(`Cloud mail requires 1–${this.#profile.maximumRecipients} total recipients and at most ${this.#profile.maximumTextBytes} UTF-8 text bytes. Nothing was submitted.`)
    if (letter.operation !== undefined && !operationId.test(letter.operation)) throw new Refusal('operation must be the operation an earlier send returned. Nothing was submitted.')
    const hash = address([this.identity, callId]).slice(7,39)
    const id = letter.operation ?? [hash.slice(0,8), hash.slice(8,12), hash.slice(12,16), hash.slice(16,20), hash.slice(20)].join('-')
    const request: ChatSubmission = {id, periodId: 'current', serviceRevision: this.#profile.revision, input: JSON.stringify({
      mailboxId: this.#box.id, from: this.configuration.address, to: letter.to, subject: letter.subject, text: letter.text,
      ...(letter.cc ? {cc: letter.cc} : {}), ...(letter.inReplyTo ? {inReplyTo: letter.inReplyTo} : {})})}
    const unconfirmed = (observation: string) => ({operationId: id, accepted: null, delivery: 'unconfirmed', observation,
      meaning: `Acceptance is not confirmed. Send this same letter again with operation "${id}" to finish it: it is sent at most once.`})
    // Cloud holds one letter per operation ID: a submission repeated with the
    // same ID returns the letter Cloud already has, never another one. So a
    // lost answer or a transient failure is retried with that ID, bounded.
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(120_000)])
    let observed: Awaited<ReturnType<GatewayClient['wait']>> | undefined, last = 'not observed'
    for (let attempt = 0; attempt < 6 && !observed; attempt++) {
      if (attempt) try {await delay(Math.min(8000, 500 * 2 ** attempt), undefined, {signal: deadline})} catch {break}
      try {await this.#client.submitMail(request, deadline)}
      catch (error) {
        if (signal.aborted) throw error
        // Cloud's own refusal names a letter it did not take.
        if (error instanceof GatewayFailure && error.refusal) return {operationId: id, accepted: false, refused: error.refusal.code,
          error: error.refusal.message, meaning: 'Cloud refused this letter; it was not sent.'}
        last = error instanceof GatewayFailure ? 'HTTP ' + error.status : 'transport failure'
        try {if ((await this.#client.recover(request, deadline)).state === 'absent') continue}
        catch {continue}
      }
      try {
        const receipt = await this.#client.wait(request, deadline, 90_000)
        if (receipt.state === 'absent') continue
        observed = receipt
      } catch (error) {
        if (signal.aborted) throw error
        last = error instanceof GatewayFailure ? 'HTTP ' + error.status : 'transport failure'
      }
    }
    if (!observed) return unconfirmed(last)
    if (observed.state === 'complete' && observed.success && observed.providerId) return {id: observed.providerId, operationId: id,
      from: this.configuration.address, accepted: true, delivery: 'unconfirmed', receipt: parsed(observed.body)}
    if (observed.state === 'complete' && observed.success === false) return {operationId: id, accepted: false,
      meaning: 'The mail provider rejected this letter; it was not sent.', receipt: parsed(observed.body)}
    return unconfirmed(observed.state)
  }
  scan(cursor: string | undefined, signal: AbortSignal) {
    if (!this.inbox) throw new Refusal('Cloud read access is unavailable')
    return this.#client.scanMail(this.#box.id, cursor, AbortSignal.any([signal, this.#stop.signal]))
  }
  async read(id: string, signal: AbortSignal): Promise<Content | undefined> {
    if (!this.inbox) throw new Refusal('Cloud read access is unavailable')
    const value = await this.#client.readMail(this.#box.id, id, AbortSignal.any([signal, this.#stop.signal]))
    return value ? {parts: [{text: JSON.stringify(value)}]} : undefined
  }
}
