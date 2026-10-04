import {ModelComponent} from '../models/component.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import type {ModelDescriptor, ModelConnection} from '../../machine/models/catalog.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {AnthropicGeneration} from './generation.ts'

export class AnthropicComponent extends ModelComponent {
  static readonly package = {credentials: [{path: ['secret'], destination: 'model:{id}', environment: ['ANTHROPIC_API_KEY']}], id: 'anthropic', revision: '2',
    presentation: {name: 'Anthropic Models', description: 'Anthropic model connections with provider-specific request and stream support.', publisher: 'Berry', version: '2', family: 'model-provider'}, dependencies: [], capabilities: [], configuration: ModelComponent.configuration, defaults: {}}
  constructor(host?: ComponentHost, installation?: ComponentRecord) {super('anthropic', host, installation)}
  connect(descriptor: ModelDescriptor, credential: string | undefined, send: typeof fetch, clock: Clock): ModelConnection | undefined {
    credential = this.credential(credential)
    if (descriptor.operation !== 'generation') throw new Error(`Unsupported provider operation: ${descriptor.provider}/${descriptor.operation}`)
    return credential ? {descriptor, generation: new AnthropicGeneration(descriptor, credential, send, clock)} : undefined
  }
}
