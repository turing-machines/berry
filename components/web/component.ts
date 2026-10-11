import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {Workspace} from '../../adapters/workspace/workspace.ts'
import {PublicHttp} from '../../adapters/http/client.ts'
import {webTools} from './tools.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import {isObject} from '../../utils/object.ts'
import {downloadTool} from './download.ts'
import {uploadTool} from './upload.ts'

export class WebComponent extends Component<ComponentContribution> {
  static readonly package = {id: 'web', revision: '4',
    presentation: {name: 'Berry Web Access', description: 'Public HTTP documents, previews, retained downloads and explicit file uploads.', publisher: 'Berry', version: '4', family: 'web'}, dependencies: [], capabilities: ['web_fetch', 'web_preview', 'download_file', 'upload_file']}
  readonly #workspace: Workspace | undefined
  constructor(host: ComponentHost, installation: ComponentRecord) {
    super(installation.id)
    const configuration = installation.selection?.configuration ?? {}
    if (!isObject(configuration) || Object.keys(configuration).length) throw new Error('Web has no mutable installation settings')
    this.#workspace = host.workspace
  }
  start(): ComponentContribution {
    const http = new PublicHttp()
    return {bindings: webTools(http, this.#workspace), bind: context => ({value: {bindings: [downloadTool(http, context), uploadTool(http, context)]}})}
  }
}
