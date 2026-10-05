import {Resource, type ResourceInterface} from './resource.ts'
import type {Json} from './memory/value.ts'
import type {Content} from './ports/content.ts'

export type MailConfiguration = Readonly<{id: string; provider: string; address: string; secret?: string; settings?: Json}>
export type Letter = Readonly<{to: readonly string[]; cc?: readonly string[]; subject: string; text: string; inReplyTo?: string;
  attachments?: readonly Readonly<{path: string; name?: string}>[]}>

export interface MailSender {
  send(letter: Letter, id: string, signal: AbortSignal): Promise<Json>
}

export interface MailInbox {
  // Stable correspondence scope, distinct from an execution's credential revision.
  // Retained cursors and pending inputs must still match their recorded resource.
  readonly cursorScope: string
  scan(cursor: string | undefined, signal: AbortSignal): Promise<Readonly<{ids: readonly string[]; cursor: string | null}>>
  read(id: string, signal: AbortSignal): Promise<Content | undefined>
}

const sender = Object.freeze({name: 'berry.mail.sender', version: 1})
const inbox = Object.freeze({name: 'berry.mail.inbox', version: 1})

// A configured mailbox, not its installation or the machine's input queue.
// Provider implementations own connections and credential scope. State and
// Endpoint retain correspondence and admission; closing never deletes an inbox.
export abstract class MailResource extends Resource {
  readonly #component: string
  protected constructor(component: string, identity: string) {
    super(identity)
    if (!component.trim()) throw new Error('Mail resource requires its supplying component')
    this.#component = component
  }
  get component(): string {return this.#component}
  get id(): string {return this.configuration.id}
  get interfaces(): readonly ResourceInterface[] {return Object.freeze([...(this.sender ? [sender] : []), ...(this.inbox ? [inbox] : [])])}
  abstract readonly version: string
  abstract readonly configuration: MailConfiguration
  abstract readonly sender: MailSender | undefined
  abstract readonly inbox: MailInbox | undefined
  abstract close(): Promise<void>
}
