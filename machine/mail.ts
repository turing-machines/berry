import {Resource, type ResourceDescription, type ResourceInterface} from './resource.ts'
import type {Json} from './memory/value.ts'
import type {Content} from './ports/content.ts'

export type MailConfiguration = Readonly<{id: string; provider: string; address: string; secret?: string; settings?: Json}>
// operation is the idempotency key of one letter: repeating a send with the
// operation an earlier result returned finishes that letter, never a second one.
export type Letter = Readonly<{to: readonly string[]; cc?: readonly string[]; subject: string; text: string; inReplyTo?: string;
  attachments?: readonly Readonly<{path: string; name?: string}>[]; operation?: string}>

export type MailAttachmentLimits = Readonly<{maximumCount: number; maximumBytes: number}>
export type MailSendLimits = Readonly<{maximumRecipients: number; maximumRecipientsPerField: number;
  maximumSubjectCharacters: number; maximumTextBytes: number; attachments: MailAttachmentLimits | null}>
export type MailReceiveInformation = Readonly<{
  // Describes the selected authority and identifiers, never message header claims.
  routing: string; cursor: string; readId: string; attachments: MailAttachmentLimits | null
}>

export interface MailSender {
  readonly sending: MailSendLimits
  send(letter: Letter, id: string, signal: AbortSignal): Promise<Json>
}

export interface MailInbox {
  // Stable correspondence scope, distinct from an execution's credential revision.
  // Retained cursors and pending inputs must still match their recorded resource.
  readonly cursorScope: string
  readonly receiving: MailReceiveInformation
  scan(cursor: string | undefined, signal: AbortSignal): Promise<Readonly<{ids: readonly string[]; cursor: string | null}>>
  read(id: string, signal: AbortSignal): Promise<Content | undefined>
}

// The address a mailbox sends from and receives at, and the installation Tool
// that operates it. Neither is a grant to use the mailbox.
export type MailResourceDescription = ResourceDescription & Readonly<{mail: Readonly<{address: string; tool: string; sending: boolean; receiving: boolean}>}>
export const mailTool = (installation: string) => installation + '.exchange'

const sender = Object.freeze({name: 'berry.mail.sender', version: 2})
const inbox = Object.freeze({name: 'berry.mail.inbox', version: 2})

// A configured mailbox, not its installation or the machine's input queue.
// Provider implementations own connections and credential scope. State and
// Endpoint retain correspondence and admission; closing never deletes an inbox.
export abstract class MailResource extends Resource {
  get interfaces(): readonly ResourceInterface[] {return Object.freeze([...(this.sender ? [sender] : []), ...(this.inbox ? [inbox] : [])])}
  abstract readonly version: string
  abstract readonly configuration: MailConfiguration
  abstract readonly sender: MailSender | undefined
  abstract readonly inbox: MailInbox | undefined
  abstract close(): Promise<void>
  get description(): MailResourceDescription {
    return Object.freeze({component: this.component, id: this.id, identity: this.identity, interfaces: this.interfaces,
      mail: Object.freeze({address: this.configuration.address, tool: mailTool(this.component), sending: !!this.sender, receiving: !!this.inbox})})
  }
}
