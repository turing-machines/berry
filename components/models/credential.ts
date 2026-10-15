import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import type {SecretResolver, SecretUse} from '../../machine/secrets.ts'
import {validateValue} from '../../machine/control/tool-definition.ts'
import {address} from '../../machine/memory/value.ts'

// Shared by API-key implementations; local and other authentication schemes do
// not inherit this requirement. A configured reference never falls back to a key.
export class ModelCredential {
  static readonly configuration = {type: 'object' as const, properties: {
    secret: {type: 'string' as const, description: 'Stored credential name. Authorize the destination model:<instance ID>. A selected credential is authoritative; missing access never switches to another account.'},
  }, additionalProperties: false}
  readonly #id: string
  readonly #custody: SecretResolver | undefined
  readonly #secret: string | undefined
  #value: SecretUse | undefined
  #closed = false
  constructor(id: string, host?: ComponentHost, installation?: ComponentRecord) {
    this.#id = id
    const configuration = installation?.selection?.configuration ?? {}
    validateValue(configuration, {...ModelCredential.configuration, additionalProperties: true})
    this.#secret = (configuration as {secret?: string}).secret
    this.#custody = host?.secrets
  }
  /** The installation names its own key; a host-supplied key is not one. */
  get configured(): boolean {return this.#secret !== undefined}
  async open(): Promise<void> {
    if (this.#closed) throw new Error('Model credential owner is closed')
    if (this.#secret !== undefined) {
      if (!this.#custody) throw new Error('Model credential custody is unavailable')
      const value = await this.#custody.use(this.#secret, 'model:' + this.#id)
      if (this.#closed) throw new Error('Model credential owner is closed')
      this.#value = value
    }
  }
  resolve(supplied: string | undefined): SecretUse | undefined {
    if (this.#closed) throw new Error('Model credential owner is closed')
    // Explicit host API keys have no custody owner. Their private digest only
    // contributes to the final binding hash; it is never a public account claim.
    return this.#secret === undefined ? supplied ? {value: supplied, version: address({provider: this.#id, key: supplied})} : undefined : this.#value
  }
  async authorize(selected: SecretUse): Promise<void> {
    if (this.#closed) throw new Error('Model credential owner is closed')
    const version = selected.version
    if (this.#secret !== undefined) {
      const current = await this.#custody!.use(this.#secret, 'model:' + this.#id)
      if (this.#closed) throw new Error('Model credential owner is closed')
      if (current.version !== version) throw new Error('Selected model credential changed; prepare an explicit new connection')
    }
  }
  close(): void {this.#value = undefined; this.#closed = true}
}
