import {componentDescriptor} from "../descriptor.ts"
import {setTimeout as delay} from 'node:timers/promises'
import {GatewayClient, GatewayFailure} from '@berry/cloud-client/gateway'
import {MailComponent} from './component.ts'
import {CloudMailResource} from './cloud.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentContribution} from '../contracts.ts'

export class CloudMailComponent extends MailComponent {
  static readonly package = componentDescriptor(new URL("./account-mail/package.yaml", import.meta.url))
  readonly #host: ComponentHost
  readonly #settings: {mailboxes: string[]; profile: string}
  readonly #resources: CloudMailResource[] = []
  readonly #stop = new AbortController()
  get resources() {return Object.freeze([...this.#resources])}
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id); this.#host = host
    this.#settings = installation.selection!.configuration as unknown as {mailboxes: string[]; profile: string}
    if (new Set(this.#settings.mailboxes).size !== this.#settings.mailboxes.length) throw new Error('Mailbox selection must contain distinct IDs')
  }
  override async start(): Promise<ComponentContribution> {
    const connection = await this.#host.accountConnection?.()
    if (!connection) return super.start()
    const client = new GatewayClient(connection.origin, connection.enrollmentId, connection.credential)
    let discovered: Awaited<ReturnType<GatewayClient['mailboxes']>>
    try {discovered = await client.mailboxes(AbortSignal.timeout(15_000))}
    catch (error) {
      if (error instanceof GatewayFailure && error.refusal) throw error
      // Cloud was unreachable at this opening. Mail opens without mailboxes and
      // asks for the next opening once Cloud answers, rather than staying off.
      void this.#rediscover(client)
      return super.start()
    }
    if (discovered.accountId !== connection.accountId) throw new Error('Discovered mailboxes belong to a different account connection')
    for (const item of discovered.mailboxes) {
      if (this.#settings.mailboxes.length && !this.#settings.mailboxes.includes(item.mailbox.id)) continue
      const profiles = discovered.profiles.filter(profile => profile.domain === item.mailbox.domain && (!this.#settings.profile || profile.revision === this.#settings.profile))
      if (profiles.length > 1) throw new Error('Select the exact funded mail profile in this component before sending')
      this.#resources.push(new CloudMailResource(this.id, connection.identity, item.mailbox, item.access, profiles[0], discovered.delivery === 'connected', client))
    }
    return super.start()
  }
  async #rediscover(client: GatewayClient): Promise<void> {
    for (let attempt = 0; !this.#stop.signal.aborted; attempt++) {
      try {await delay(Math.min(60_000, 5000 * 2 ** attempt), undefined, {signal: this.#stop.signal})} catch {return}
      try {await client.mailboxes(AbortSignal.any([this.#stop.signal, AbortSignal.timeout(15_000)]))}
      catch {continue}
      this.#host.reopenRequired?.()
      return
    }
  }
  override async close(): Promise<void> {
    this.#stop.abort()
    await super.close()
  }
}
