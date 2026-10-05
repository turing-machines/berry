import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {ModelProvider, ModelInventory} from '../../machine/models/provider.ts'
import type {ModelDescriptor} from '../../machine/models/descriptor.ts'
import type {ModelOperationResource} from '../../machine/models/resource.ts'
import type {Clock} from '../../machine/control/clock.ts'

// A provider contributes the same object that owns its descriptions and protocol.
// Authentication and transport requirements belong to concrete implementations.
export abstract class ModelProviderComponent extends Component<ComponentContribution> implements ModelProvider {
  start(): ComponentContribution | Promise<ComponentContribution> {return {providers: [this]}}
  abstract describe(): ModelInventory
  abstract connect(descriptor: ModelDescriptor, credential: string | undefined, send: typeof fetch, clock: Clock): ModelOperationResource | undefined
}
