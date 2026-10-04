import {Component} from '../../machine/component.ts'
import type {ComponentContribution, BindingContext, BoundComponent} from '../contracts.ts'
import type {Workspace} from '../../adapters/workspace/workspace.ts'
import type {SecretVault} from '../../adapters/secrets/vault.ts'
import {ResendMailProvider} from './resend.ts'
import type {MailProvider, MailProviderType, MailConfiguration} from './provider.ts'
import {Mail} from './mail.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'

export class MailComponent extends Component<ComponentContribution> {
  static readonly package = {id: 'mail', revision: '1', dependencies: [], capabilities: ['mail'], configuration: {
    type: 'array' as const, description: 'Configured mailboxes. Secret names refer to credential custody; never enter credential values here.', maxItems: 16,
    items: {type: 'object' as const, properties: {id: {type: 'string' as const}, provider: {type: 'string' as const}, address: {type: 'string' as const},
      secret: {type: 'string' as const, description: 'Credential custody name.'}, settings: {}}, required: ['id', 'provider', 'address'], additionalProperties: false}}}
  readonly #workspace: Workspace | undefined
  readonly #custody: SecretVault | undefined
  readonly #configuration: readonly MailConfiguration[]
  readonly #providers: ReadonlyMap<string, MailProviderType>
  #boxes: MailProvider[] = []
  constructor(host: ComponentHost, installation: ComponentRecord, _dependencies?: unknown, providers: readonly MailProviderType[] = [ResendMailProvider]) {
    super(installation.id)
    this.#workspace = host.workspace; this.#custody = host.secrets
    this.#configuration = (installation.selection?.configuration ?? []) as readonly MailConfiguration[]
    this.#providers = new Map(providers.map(provider => [provider.id, provider]))
    if (this.#providers.size !== providers.length) throw new Error('Mail provider IDs must be unique')
  }
  start(): ComponentContribution {
    if (!Array.isArray(this.#configuration) || this.#configuration.length > 16) throw new Error('Configure at most 16 mailboxes')
    const workspace = this.#workspace, secrets = this.#custody
    if (new Set(this.#configuration.map(configuration => configuration.id)).size !== this.#configuration.length) throw new Error('Mailboxes require unique IDs')
    for (const configuration of this.#configuration) {
      const Provider = this.#providers.get(configuration.provider)
      if (!Provider) throw new Error('Mail provider is unavailable: ' + configuration.provider)
      if (!workspace || !secrets) throw new Error('Configured mail requires workspace and credential custody')
      this.#boxes.push(new Provider(configuration, secrets, workspace))
    }
    return {bind: this.bind.bind(this)}
  }
  bind(access: BindingContext): {value: BoundComponent; close(): Promise<void>} {
    const mail = new Mail(access, this.#boxes)
    return {value: {bindings: [mail.binding], scope: mail.scope.bind(mail)}, close: mail.close.bind(mail)}
  }
  override async close(): Promise<void> {
    const results = await Promise.allSettled(this.#boxes.splice(0).map(box => box.close()))
    const errors = results.flatMap(result => result.status === 'rejected' ? [result.reason] : [])
    if (errors.length) throw new AggregateError(errors, 'Mail provider cleanup is unconfirmed')
  }
}
