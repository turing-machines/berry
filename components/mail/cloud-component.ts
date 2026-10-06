import {GatewayClient} from '@berry/cloud-client/gateway'
import {MailComponent} from './component.ts'
import {CloudMailResource} from './cloud.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentContribution} from '../contracts.ts'

export class CloudMailComponent extends MailComponent {
  static readonly package = {id: 'cloud-mail', revision: '1',
    presentation: {name: 'Berry Account Mail', description: 'Use account-owned Berry mailboxes with independent read and send access for this machine.', publisher: 'Berry', version: '1', family: 'mail'},
    dependencies: [], capabilities: ['{id}.mail'], defaults: {mailboxes: [], profile: ''}, configuration: {
      type: 'object' as const, properties: {
        mailboxes: {type: 'array' as const, maxItems: 16, items: {type: 'string' as const}, description: 'Optional distinct mailbox IDs. Empty selects all mailboxes Cloud currently permits this machine to use.'},
        profile: {type: 'string' as const, description: 'Optional exact sending profile revision. Required when more than one funded profile is available for a mailbox domain.'}},
      required: ['mailboxes', 'profile'], additionalProperties: false}}
  readonly #host: ComponentHost
  readonly #settings: {mailboxes: string[]; profile: string}
  readonly #resources: CloudMailResource[] = []
  get resources() {return Object.freeze([...this.#resources])}
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id, installation.id + '.mail'); this.#host = host
    this.#settings = installation.selection!.configuration as unknown as {mailboxes: string[]; profile: string}
    if (new Set(this.#settings.mailboxes).size !== this.#settings.mailboxes.length) throw new Error('Mailbox selection must contain distinct IDs')
  }
  override async start(): Promise<ComponentContribution> {
    const connection = await this.#host.accountConnection?.()
    if (!connection) return super.start()
    const client = new GatewayClient(connection.origin, connection.enrollmentId, connection.credential)
    const discovered = await client.mailboxes(AbortSignal.timeout(15_000))
    if (discovered.accountId !== connection.accountId) throw new Error('Discovered mailboxes belong to a different account connection')
    for (const item of discovered.mailboxes) {
      if (this.#settings.mailboxes.length && !this.#settings.mailboxes.includes(item.mailbox.id)) continue
      const profiles = discovered.profiles.filter(profile => profile.domain === item.mailbox.domain && (!this.#settings.profile || profile.revision === this.#settings.profile))
      if (profiles.length > 1) throw new Error('Select the exact funded mail profile in this component before sending')
      this.#resources.push(new CloudMailResource(this.id, connection.identity, item.mailbox, item.access, profiles[0], discovered.delivery === 'connected', client))
    }
    return super.start()
  }
}
