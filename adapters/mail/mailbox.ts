import type {InvocationContext} from '../../runtime/control/executor.ts'
import type {Outcome} from '../../runtime/control/outcome.ts'
import {capture, type Value} from '../../runtime/memory/value.ts'
import {Resource, type ResourceIdentity} from '../resource.ts'
import type {LetterText, MailSendLimits} from './letter.ts'

// A placement supplies only the operations authorized on this mailbox revision.
export type MailSubmission = LetterText & Readonly<{attachments?: readonly Readonly<{filename: string; mediaType: string; raw: string}>[]}>
export type MailContext = Pick<InvocationContext, 'id' | 'scope' | 'sessionId' | 'threadId' | 'packageOrigin' | 'signal'>
type MailOperations = Readonly<{
  sender?: Readonly<{limits: MailSendLimits
    send(letter: MailSubmission, ctx: MailContext): Promise<Outcome>
    lookup?(callId: string, letter: MailSubmission, signal: AbortSignal): Promise<Outcome | null>
    status?(receipt: Value, signal: AbortSignal): Promise<Value>}>
  inbox?: Readonly<{identity: string; scan(after: string | undefined, signal: AbortSignal): Promise<{ids: readonly string[]; cursor: string | null}>
    read(message: string, signal: AbortSignal): Promise<Value>}>}>

export class Mailbox extends Resource {
  readonly address: string
  readonly provider: string
  readonly sender?: NonNullable<MailOperations['sender']>
  readonly inbox?: NonNullable<MailOperations['inbox']>

  constructor(reference: ResourceIdentity, address: string, provider: string, operations: MailOperations = {}) {
    super(reference)
    this.address = address
    this.provider = provider
    if (operations.sender) this.sender = operations.sender
    if (operations.inbox) this.inbox = operations.inbox
  }

  get interfaces() {
    const names = [...(this.sender ? ['mail.send'] : []), ...(this.sender?.status ? ['mail.status'] : []),
      ...(this.inbox ? ['mail.scan', 'mail.read'] : [])]
    return names.map(name => ({name, version: 1}))
  }
  override describe() {
    const sending = this.sender ? capture(this.sender.limits, 4096) as MailSendLimits : null
    return Object.freeze({...super.describe(), mail: Object.freeze({address: this.address, provider: this.provider,
      sending, receiving: this.inbox !== undefined})})
  }
}
export type MailDirectory = Readonly<{id: string; selection: Value; list(signal: AbortSignal): Promise<readonly Mailbox[]>}>
