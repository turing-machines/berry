import type {Json} from '../../machine/memory/value.ts'
import type {Content} from '../../machine/ports/content.ts'
import type {SecretVault} from '../../adapters/secrets/vault.ts'
import type {Workspace} from '../../adapters/workspace/workspace.ts'

export type MailConfiguration = Readonly<{id: string; provider: string; address: string; secret?: string; settings?: Json}>
export type Letter = Readonly<{to: readonly string[]; cc?: readonly string[]; subject: string; text: string; inReplyTo?: string;
  attachments?: readonly Readonly<{path: string; name?: string}>[]}>

export interface MailSender {
  send(letter: Letter, id: string, signal: AbortSignal): Promise<Json>
}

export interface MailInbox {
  // The provider interprets its cursor and establishes complete coverage before
  // returning stable message IDs in admission order. Mail owns durable admission.
  scan(cursor: string | undefined, signal: AbortSignal): Promise<Readonly<{ids: readonly string[]; cursor: string | null}>>
  read(id: string, signal: AbortSignal): Promise<Content | undefined>
}

export abstract class MailProvider {
  abstract readonly version: string
  abstract readonly configuration: MailConfiguration
  abstract readonly sender: MailSender | undefined
  abstract readonly inbox: MailInbox | undefined
  async close(): Promise<void> {}
}

export interface MailProviderType {
  readonly id: string
  new(configuration: MailConfiguration, secrets: SecretVault, workspace: Workspace): MailProvider
}
