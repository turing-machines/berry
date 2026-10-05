import {Component} from '../../machine/component.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentHost} from '../host.ts'
import type {BindingContext, ComponentContribution} from '../contracts.ts'
import {DockerClient} from '../../adapters/docker/client.ts'
import type {SecretResolver} from '../../machine/secrets.ts'
import {ContainerServiceDriver} from './driver.ts'
import {isObject} from '../../utils/object.ts'

export class DockerContainerComponent extends Component<ComponentContribution> {
  static readonly package = {secretUses: ['container'], id: 'container', revision: '1',
    presentation: {name: 'Berry Docker Containers', description: 'Managed containers through the configured Docker daemon.', publisher: 'Berry', version: '1', family: 'container'}, dependencies: [], capabilities: []}
  readonly #docker: DockerClient
  readonly #access: BindingContext | undefined
  readonly #secrets: SecretResolver | undefined
  readonly #restricted: boolean
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id)
    const configuration = installation.selection?.configuration ?? {}
    if (!isObject(configuration) || Object.keys(configuration).length) throw new Error('Container daemon access belongs to host configuration')
    this.#docker = new DockerClient(host.dockerEnvironment ?? host.environment)
    this.#access = host.access; this.#secrets = host.secrets; this.#restricted = host.sandbox !== undefined
  }
  start(): ComponentContribution {
    if (this.#restricted) throw new Error('Container services cannot bypass the configured Computer sandbox')
    if (!this.#access || !this.#secrets) return {drivers: []}
    const resource = new ContainerServiceDriver(this.id, this.#docker, this.#access.state, this.#secrets, this.#access.machineId)
    return {drivers: [resource], resources: [resource]}
  }
}
