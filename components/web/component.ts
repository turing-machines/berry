import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {Workspace} from '../../adapters/workspace/workspace.ts'
import {PublicHttp} from '../../adapters/http/client.ts'
import {webTools} from './tools.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import {isObject} from '../../utils/object.ts'
import {downloadTool} from './download.ts'

export class WebComponent extends Component<ComponentContribution> {
  static readonly package = {id: 'web', revision: '2',
    presentation: {name: 'Berry Web Access', description: 'Public HTTP document access and previews, independent of a search provider.', publisher: 'Berry', version: '2', family: 'web'}, dependencies: [], capabilities: ['web_fetch', 'web_preview']}
  readonly #workspace: Workspace | undefined
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id)
    const configuration = installation.selection?.configuration ?? {}
    if (!isObject(configuration) || Object.keys(configuration).length) throw new Error('Web has no mutable installation settings')
    this.#workspace = host.workspace
  }
  start(): ComponentContribution {
    const http = new PublicHttp()
    return {bindings: webTools(http, this.#workspace)}
  }
}

// An explicit package update adds file retention. Existing revision-2 Tools and
// accepted preparations keep their original definitions and authority.
export class WebContentComponent extends WebComponent {
  static override readonly package = {...WebComponent.package, revision: '3',
    capabilities: [...WebComponent.package.capabilities, 'download_file'],
    presentation: {...WebComponent.package.presentation, version: '3', description: 'Public HTTP documents, previews and complete downloads into retained Content.'}}
  override start(): ComponentContribution {
    return {...super.start(), bind: context => ({value: {bindings: [downloadTool(new PublicHttp(), context)]}})}
  }
}
