import {MailComponent} from './component.ts'
import {ResendMailProvider} from './resend.ts'
import type {MailProvider} from './provider.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'

export type ResendConfiguration = Readonly<{id: string; address: string; secret: string}>

export class ResendComponent extends MailComponent {
  static readonly package = {credentials: [{path: ['*', 'secret'], destination: 'mail:https://api.resend.com'}], id: 'mail', revision: '2',
    presentation: {name: 'Berry Resend Mail', description: 'Send mail and receive correspondence using Resend accounts.', publisher: 'Berry', version: '2', family: 'mail'}, dependencies: [], capabilities: ['mail'], defaults: [], configuration: {
    type: 'array' as const, description: 'Configured mailboxes. Secret names refer to credential custody; never enter credential values here.', maxItems: 16,
    items: {type: 'object' as const, properties: {id: {type: 'string' as const}, address: {type: 'string' as const},
      secret: {type: 'string' as const, description: 'Credential custody name authorized for mail:https://api.resend.com.'}}, required: ['id', 'address', 'secret'], additionalProperties: false}}}
  protected readonly mailboxes: readonly MailProvider[]
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id)
    const configuration = (installation.selection?.configuration ?? []) as readonly ResendConfiguration[]
    if (!Array.isArray(configuration) || configuration.length > 16) throw new Error('Configure at most 16 Resend mailboxes')
    if (configuration.length && (!host.workspace || !host.secrets)) throw new Error('Resend requires workspace and credential custody')
    this.mailboxes = configuration.map(account => new ResendMailProvider({...account, provider: 'resend'}, host.secrets!, host.workspace!))
  }
}
