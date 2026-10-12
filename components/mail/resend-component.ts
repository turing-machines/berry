import {MailComponent} from './component.ts'
import {ResendMailResource} from './resend.ts'
import type {MailResource} from '../../machine/mail.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import {SecretUnavailable, type SecretUse} from '../../machine/secrets.ts'

export type ResendConfiguration = Readonly<{id: string; address: string; secret: string; webhook?: string}>

export class ResendComponent extends MailComponent {
  static readonly package = {credentials: [{path: ['*', 'secret'], destination: 'mail:https://api.resend.com'}], id: 'mail', revision: '4',
    presentation: {name: 'Berry Resend Mail', description: 'Use your own Resend credential to send mail. Receive through an explicitly selected Resend webhook event source.', publisher: 'Berry', version: '4', family: 'mail'}, dependencies: [], capabilities: ['{id}.exchange'], defaults: [], configuration: {
    type: 'array' as const, description: 'Configured mailboxes. Secret names refer to credential custody; never enter credential values here.', maxItems: 16,
    items: {type: 'object' as const, properties: {id: {type: 'string' as const}, address: {type: 'string' as const},
      secret: {type: 'string' as const, description: 'Credential custody name authorized for mail:https://api.resend.com.'},
      webhook: {type: 'string' as const, description: 'Optional existing Resend webhook UUID subscribed to email.received. Receiving reads its authenticated event history and requires API access to those events. Omit for sending only. Berry does not create, replay or change the webhook.'}}, required: ['id', 'address', 'secret'], additionalProperties: false}}}
  readonly #host: ComponentHost
  readonly #configuration: readonly ResendConfiguration[]
  readonly #resources: MailResource[] = []
  get resources(): readonly MailResource[] {return Object.freeze([...this.#resources])}
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id)
    const configuration = (installation.selection?.configuration ?? []) as readonly ResendConfiguration[]
    if (!Array.isArray(configuration) || configuration.length > 16) throw new Error('Configure at most 16 Resend mailboxes')
    if (configuration.length && (!host.workspace || !host.secrets)) throw new Error('Resend requires workspace and credential custody')
    this.#host = host
    this.#configuration = configuration
  }
  override async start(): Promise<ComponentContribution> {
    const host = this.#host
    for (const account of this.#configuration) {
      let selected: SecretUse | undefined
      try {selected = await host.secrets!.use(account.secret, 'mail:https://api.resend.com')}
      catch (error) {if (!(error instanceof SecretUnavailable)) throw error}
      this.#resources.push(new ResendMailResource(this.id, {...account, provider: 'resend'}, selected, host.secrets!, host.workspace!))
    }
    return super.start()
  }
}
