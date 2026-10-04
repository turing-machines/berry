import {Component} from '../../machine/component.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {ModelProvider} from '../../machine/models/provider.ts'
import type {ModelDescriptor, ModelConnection} from '../../machine/models/catalog.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {AnthropicGeneration} from './generation.ts'
import {isObject} from '../../utils/object.ts'

export class AnthropicComponent extends Component<ComponentContribution> implements ModelProvider {
  static readonly package = {id: 'anthropic', revision: '1', dependencies: [], capabilities: []}
  constructor(_host?: ComponentHost, installation?: ComponentRecord) {
    super(installation?.id ?? 'anthropic')
    const configuration = installation?.selection?.configuration ?? {}
    if (!isObject(configuration) || Object.keys(configuration).length) throw new Error('Anthropic connections use the model catalog and credential custody')
  }
  start(): ComponentContribution {return {providers: [this]}}
  connect(descriptor: ModelDescriptor, credential: string | undefined, send: typeof fetch, clock: Clock): ModelConnection | undefined {
    if (descriptor.operation !== 'generation') throw new Error(`Unsupported provider operation: ${descriptor.provider}/${descriptor.operation}`)
    return credential ? {descriptor, generation: new AnthropicGeneration(descriptor, credential, send, clock)} : undefined
  }
}
