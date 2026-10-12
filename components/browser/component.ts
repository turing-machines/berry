import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import {isObject} from '../../utils/object.ts'
import {PlaywrightBrowserResource, browserOperations} from './resource.ts'

export class PlaywrightBrowserComponent extends Component<ComponentContribution> {
  static readonly package = {id: 'browser', revision: '2',
    presentation: {name: 'Berry Playwright Browser', description: 'Chromium browser automation and observation through Playwright.', publisher: 'Berry', version: '2', family: 'browser'}, dependencies: [], capabilities: browserOperations.map(operation => '{id}.' + operation),
    defaults: {headless: true}, configuration: {type: 'object' as const, description: 'Browser connection settings. Changes apply when the machine is reopened.', properties: {
      headless: {type: 'boolean' as const, description: 'Run a local browser without a separate window.'},
      executablePath: {type: 'string' as const, description: 'Optional path to an installed Chromium executable.'},
      cdpEndpoint: {type: 'string' as const, description: 'Optional connection to an existing browser. That browser retains its own lifetime.'},
    }, additionalProperties: false}}
  readonly resource: PlaywrightBrowserResource | undefined

  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id)
    const settings = installation.selection?.configuration ?? {}
    if (!isObject(settings) || Object.keys(settings).some(key => !['headless', 'executablePath', 'cdpEndpoint'].includes(key))
      || settings.headless !== undefined && typeof settings.headless !== 'boolean'
      || settings.executablePath !== undefined && typeof settings.executablePath !== 'string'
      || settings.cdpEndpoint !== undefined && typeof settings.cdpEndpoint !== 'string') throw new Error('Invalid browser installation settings')
    if (host.browserEndpoint && settings.cdpEndpoint) throw new Error('This host supplies the browser connection; an installation cannot replace its owned browser')
    this.resource = host.workspace && host.state ? new PlaywrightBrowserResource(this.id, {
      workspace: host.workspace.root, profile: host.state + '.browser', environment: host.environment, headless: true, ...settings,
      ...(host.browserEndpoint ? {cdpEndpoint: host.browserEndpoint, embedded: true} : {}),
    }) : undefined
  }

  async start(): Promise<ComponentContribution> {
    const resource = this.resource
    if (!resource) return {bindings: []}
    await resource.open()
    return {resources: [resource], bindings: resource.bindings, channels: [resource.view],
      views: [{id: 'browser', title: 'Browser', profile: 'browser', resource: resource.view.name}]}
  }

  override async close(): Promise<void> {await this.resource?.close()}
}
