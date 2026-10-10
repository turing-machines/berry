import {Component} from '../../machine/component.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {ComponentHost} from '../host.ts'
import {ComputerComponent} from '../computer/contract.ts'
import {acpConfiguration, readACPConfiguration, type ACPConfiguration} from './configuration.ts'
import {ACPResource} from './resource.ts'

export class ACPComponent extends Component<ComponentContribution> {
  static readonly package = {id: 'acp', revision: '8', dependencies: ['computer'], capabilities: ['{id}.prompt', '{id}.session', '{id}.interact', '{id}.connect', '{id}.operate', '{id}.delegate', '{id}.converse'],
    presentation: {name: 'ACP harness', description: 'Use an explicitly reviewed local harness and its native profile through Berry conversations.',
      publisher: 'Berry', version: '1', family: 'harness'}, configuration: acpConfiguration}
  readonly #computer: ComputerComponent
  readonly #configuration: ACPConfiguration
  readonly #workspace: string
  readonly #host: ComponentHost
  constructor(host: ComponentHost, installation: ComponentRecord, dependencies: ReadonlyMap<string, Component<ComponentContribution>>) {
    super(installation.id, [...dependencies.values()])
    const computer = dependencies.get('computer')
    if (!(computer instanceof ComputerComponent) || !host.workspace) throw new Error('ACP requires a Computer and an explicit workspace')
    this.#host = host; this.#computer = computer; this.#workspace = host.workspace.root
    this.#configuration = readACPConfiguration(installation.selection?.configuration ?? {})
  }
  start(): ComponentContribution {
    return {bind: ({state, content}) => {
      if (!this.#computer.resource) throw new Error('ACP Computer is unavailable')
      const resource = new ACPResource(this.id, this.#computer.resource, this.#configuration, this.#workspace, state, undefined, this.#host.clock, this.#host.workspace, content.retain?.bind(content))
      return {value: {resources: [resource], bindings: [resource.binding, resource.sessionBinding, resource.interactiveBinding, resource.connectedBinding, resource.operationalBinding, resource.delegatedBinding, resource.conversationBinding], channels: [resource.terminalChannel]}, close: () => resource.close()}
    }}
  }
}
