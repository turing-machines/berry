import {Component, type ComponentContext} from '../../machine/component.ts'
import type {ComponentRecord, ComponentPackage} from '../../machine/components.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {ComponentHost} from '../host.ts'
import {computerResource} from '../computer/contract.ts'
import {acpConfiguration, readACPConfiguration, type ACPConfiguration} from './configuration.ts'
import {ACPResource} from './resource.ts'
import {address} from '../../machine/memory/value.ts'

export class ACPComponent extends Component<ComponentContribution> {
  static readonly package: ComponentPackage = {id: 'acp', revision: '10', dependencies: ['computer'], capabilities: ['{id}.prompt', '{id}.session', '{id}.sessions', '{id}.history'],
    presentation: {name: 'ACP harness', description: 'Use an explicitly reviewed local harness and its native profile through Berry conversations.',
      publisher: 'Berry', version: '1', family: 'harness'}, configuration: acpConfiguration}
  readonly #sessions: boolean
  readonly #history: boolean
  readonly #computer: Component<ComponentContribution>
  readonly #configuration: ACPConfiguration
  readonly #workspace: string
  readonly #host: ComponentHost
  constructor(host: ComponentHost, installation: ComponentRecord, dependencies: ReadonlyMap<string, Component<ComponentContribution>>) {
    super(installation.id, [...dependencies.values()])
    this.#sessions = !!installation.selection?.package.capabilities.includes('{id}.sessions')
    this.#history = !!installation.selection?.package.capabilities.includes('{id}.history')
    const computer = dependencies.get('computer')
    if (!computer || !host.workspace) throw new Error('ACP requires a Computer and an explicit workspace')
    this.#host = host; this.#computer = computer; this.#workspace = host.workspace.root
    this.#configuration = readACPConfiguration(installation.selection?.configuration ?? {})
  }
  start(context: ComponentContext): ComponentContribution {
    const computer = computerResource(context, this.#computer)
    return {bind: ({state, content, origin}) => {
      const scope = address({platform: this.#configuration.runtime.candidate.platform, home: this.#configuration.home, profile: this.#configuration.runtime.candidate.profile})
      const resource = new ACPResource(this.id, computer, this.#configuration, this.#workspace, state, undefined, this.#host.clock, this.#host.workspace, content.retain?.bind(content), {scope, sessions: this.#sessions, ...(origin ? {origin} : {})})
      return {value: {resources: [resource], ...(this.#history ? {history: resource.historySource({get: ref => content.value(ref)})} : {}), bindings: [resource.binding, resource.sessionBinding, ...(this.#sessions ? [resource.sessionsBinding] : []), ...(this.#history ? [resource.historyBinding] : [])], channels: [resource.terminalChannel]}, close: () => resource.close()}
    }}
  }
}

export class ACPV9 extends ACPComponent {
  static override readonly package: ComponentPackage = {...ACPComponent.package, revision: '9', capabilities: ['{id}.prompt', '{id}.session', '{id}.sessions']}
}

export class ACPV8 extends ACPComponent {
  static override readonly package: ComponentPackage = {...ACPComponent.package, revision: '8',
    capabilities: ['{id}.prompt', '{id}.session', '{id}.interact', '{id}.connect', '{id}.operate', '{id}.delegate', '{id}.converse'],
    configuration: {type: acpConfiguration.type!, oneOf: acpConfiguration.oneOf!,
      properties: Object.fromEntries(Object.entries(acpConfiguration.properties!).filter(([name]) => name !== 'session')),
      required: acpConfiguration.required!.filter(name => name !== 'session')}}
}
