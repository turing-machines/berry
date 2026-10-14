import {componentDescriptor} from "../descriptor.ts"
import {MailComponent} from './component.ts'
import {ResendMailResource} from './resend.ts'
import type {MailResource} from '../../machine/mail.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import {SecretUnavailable, type SecretUse} from '../../machine/secrets.ts'

export type ResendConfiguration = Readonly<{id: string; address: string; secret: string; webhook?: string}>

export class ResendComponent extends MailComponent {
  static readonly package = componentDescriptor(new URL("./package.yaml", import.meta.url))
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
