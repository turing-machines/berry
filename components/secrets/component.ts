import {componentDescriptor} from "../descriptor.ts"
import {Component} from '../../machine/component.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentContribution} from '../contracts.ts'
import {SecretVault} from './vault.ts'
import {address} from '../../machine/memory/value.ts'
import {resolve, relative, sep} from 'node:path'

// The managed installation owns local custody. No host-global vault exists.
export class BerryVaultComponent extends Component<ComponentContribution> {
  static readonly package = componentDescriptor(new URL("./package.yaml", import.meta.url))
  readonly #protection: ComponentHost['keyProtection']
  readonly #directory: string
  #vault: SecretVault | undefined
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id)
    this.#protection = host.keyProtection
    if (!host.state) throw new Error('Berry Vault requires a persistent machine location')
    this.#directory = resolve(host.state + (this.id === 'vault' ? '.secrets' : '.secrets.' + address(this.id).slice(7)))
    if (host.workspace) {
      const path = relative(host.workspace.root, this.#directory)
      if (!path || path !== '..' && !path.startsWith('..' + sep)) throw new Error('Credential custody must be outside the workspace')
    }
  }
  start(): ComponentContribution {
    // An unavailable encrypted file remains inspectable through recovery settings.
    // Resolution and mutation report failure without replacing it.
    this.#vault = new SecretVault(this.id, this.#directory, this.#protection)
    return {secrets: this.#vault, resources: [this.#vault]}
  }
  override async close(): Promise<void> {this.#vault?.close(); this.#vault = undefined}
}
