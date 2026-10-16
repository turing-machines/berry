import {componentDescriptor} from "../descriptor.ts"
import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import {isObject} from '../../utils/object.ts'
import {PlaywrightBrowserResource} from './resource.ts'
import {SandboxConnection} from '../../adapters/sandbox/connection.ts'

export class PlaywrightBrowserComponent extends Component<ComponentContribution> {
  static readonly package = componentDescriptor(new URL("./package.yaml", import.meta.url))
  readonly resource: PlaywrightBrowserResource | undefined
  readonly #sandbox: SandboxConnection | undefined

  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id)
    const settings = installation.selection?.configuration ?? {}
    if (!isObject(settings) || Object.keys(settings).some(key => !['headless', 'executablePath', 'cdpEndpoint'].includes(key))
      || settings.headless !== undefined && typeof settings.headless !== 'boolean'
      || settings.executablePath !== undefined && typeof settings.executablePath !== 'string'
      || settings.cdpEndpoint !== undefined && typeof settings.cdpEndpoint !== 'string') throw new Error('Invalid browser installation settings')
    if (host.browserEndpoint && settings.cdpEndpoint) throw new Error('This host supplies the browser connection; an installation cannot replace its owned browser')
    // A hosted machine's browser runs in its sandbox, beside its programs.
    if (host.sandboxEndpoint && (settings.cdpEndpoint || settings.executablePath || host.browserEndpoint))
      throw new Error('A hosted machine\'s browser is the one in its sandbox')
    this.#sandbox = host.sandboxEndpoint && host.workspace ? new SandboxConnection(this.id, host.sandboxEndpoint, host.workspace.root) : undefined
    this.resource = host.workspace && host.state ? new PlaywrightBrowserResource(this.id, {
      workspace: host.workspace.root, profile: host.state + '.browser', environment: host.environment, headless: true, ...settings,
      ...(host.browserEndpoint ? {cdpEndpoint: host.browserEndpoint, embedded: true} : {}),
    }, this.#sandbox) : undefined
  }

  async start(): Promise<ComponentContribution> {
    const resource = this.resource
    if (!resource) return {bindings: []}
    await resource.open()
    return {resources: [resource], bindings: resource.bindings, channels: [resource.view],
      views: [{id: 'browser', title: 'Browser', profile: 'browser', resource: resource.view.name}]}
  }

  override async close(): Promise<void> {
    try {await this.resource?.close()} finally {await this.#sandbox?.close()}
  }
}
