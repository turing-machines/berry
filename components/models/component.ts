import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ModelProvider} from '../../machine/models/provider.ts'
import type {ModelDescriptor, ModelConnection} from '../../machine/models/catalog.ts'
import type {Clock} from '../../machine/control/clock.ts'
import type {SecretVault} from '../../adapters/secrets/vault.ts'
import {validateValue} from '../../machine/control/tool-definition.ts'

// The family owns credential resolution, never model-specific wire formats.
// Offline normalization/connection remains usable with an explicitly supplied key.
export abstract class ModelComponent extends Component<ComponentContribution> implements ModelProvider {
  static readonly configuration = {type: 'object' as const, properties: {
    secret: {type: 'string' as const, description: 'Stored credential name. Authorize the destination model:<instance ID>. A selected credential is authoritative; missing access never switches to another account.'},
  }, additionalProperties: false}
  readonly #custody: SecretVault | undefined
  readonly #secret: string | undefined
  #credential: string | undefined
  constructor(id: string, host?: ComponentHost, installation?: ComponentRecord) {
    super(installation?.id ?? id)
    const configuration = installation?.selection?.configuration ?? {}
    // The concrete package owns its complete schema. The family validates its
    // custody field while leaving vendor-specific settings to that contract.
    validateValue(configuration, {...ModelComponent.configuration, additionalProperties: true})
    this.#secret = (configuration as {secret?: string}).secret
    this.#custody = host?.secrets
  }
  async start(): Promise<ComponentContribution> {
    if (this.#secret !== undefined) {
      if (!this.#custody) throw new Error('Model credential custody is unavailable')
      this.#credential = await this.#custody.use(this.#secret, 'model:' + this.id)
    }
    return {providers: [this]}
  }
  protected credential(supplied: string | undefined): string | undefined {
    return this.#secret === undefined ? supplied : this.#credential
  }
  abstract connect(descriptor: ModelDescriptor, credential: string | undefined, send: typeof fetch, clock: Clock): ModelConnection | undefined
  override async close(): Promise<void> {this.#credential = undefined}
}
