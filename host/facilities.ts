import type {Logger} from '../utils/log.ts'
import {webReads} from '../adapters/web/reads.ts'
import {webTransfers} from '../adapters/web/transfers.ts'
import {mcpDiscovery} from '../adapters/mcp/discovery.ts'
import {PublicHttp} from '../adapters/http/client.ts'
import {webLookup} from '../adapters/http/web-lookup.ts'
import {httpRequest} from '../adapters/http/request.ts'
import {fileRead} from '../adapters/files/read.ts'
import {isDigest} from '../runtime/memory/reference.ts'
import {Content} from '../runtime/memory/content.ts'
import type {BindingDefinition} from '../runtime/linking/binding.ts'

type Supplier = readonly [string, BindingDefinition]

export class Facilities {
  readonly #requirements = new Map<string, BindingDefinition>()
  readonly bindings: readonly BindingDefinition[]

  static bind(id: string, definition: Omit<BindingDefinition, 'id' | 'body'>): Supplier {
    const requirement = new Content({kind: id}, 1024)
    return [requirement.ref, {id, body: requirement.value, ...definition}]
  }

  static standard(entries: Iterable<Supplier>, log?: Logger) {
    const supplied = [...entries], selected = new Set(supplied.map(([ref]) => ref))
    const http = new PublicHttp()
    const web = new PublicHttp({lookup: webLookup(http, log)})
    const defaults = [...webReads(web, log), ...webTransfers(web, log), httpRequest(http), mcpDiscovery(http)]
    return new Facilities([fileRead, ...defaults.filter(([ref]) => !selected.has(ref)), ...supplied])
  }

  constructor(entries: Iterable<Supplier>) {
    const identities = new Map<string, BindingDefinition>()
    for (const [ref, binding] of entries) {
      if (!isDigest(ref) || !binding || typeof binding.id !== 'string' || !binding.id.trim() || typeof binding.executor?.execute !== 'function')
        throw new Error('Invalid supplied facility')
      if (this.#requirements.has(ref) || identities.has(binding.id) && identities.get(binding.id) !== binding)
        throw new Error('Conflicting supplied facility: ' + binding.id)
      identities.set(binding.id, binding)
      this.#requirements.set(ref, binding)
    }
    this.bindings = Object.freeze([...identities.values()])
  }

  extend(entries: Iterable<Supplier>): Facilities {return new Facilities([...this.#requirements, ...entries])}

  get(ref: string): BindingDefinition | undefined {return this.#requirements.get(ref)}
}
