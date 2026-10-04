import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import {validateValue} from '../../machine/control/tool-definition.ts'

// Shared by API-key implementations; local and other authentication schemes do
// not inherit this requirement. A configured reference never falls back to a key.
export class ModelCredential {
  static readonly configuration = {type: 'object' as const, properties: {
    secret: {type: 'string' as const, description: 'Stored credential name. Authorize the destination model:<instance ID>. A selected credential is authoritative; missing access never switches to another account.'},
  }, additionalProperties: false}
  readonly #id: string
  readonly #custody: SecretResolver | undefined
  readonly #secret: string | undefined
  #value: string | undefined
  constructor(id: string, host?: ComponentHost, installation?: ComponentRecord) {
    this.#id = id
    const configuration = installation?.selection?.configuration ?? {}
    validateValue(configuration, {...ModelCredential.configuration, additionalProperties: true})
    this.#secret = (configuration as {secret?: string}).secret
    this.#custody = host?.secrets
  }
  async open(): Promise<void> {
    if (this.#secret !== undefined) {
      if (!this.#custody) throw new Error('Model credential custody is unavailable')
      this.#value = await this.#custody.use(this.#secret, 'model:' + this.#id)
    }
  }
  resolve(supplied: string | undefined): string | undefined {return this.#secret === undefined ? supplied : this.#value}
  close(): void {this.#value = undefined}
}
