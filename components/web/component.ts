import {componentDescriptor} from "../descriptor.ts"
import {Component} from '../../machine/component.ts'
import type {ComponentContribution} from '../contracts.ts'
import {PublicHttp} from '../../adapters/http/client.ts'
import {webTools} from './tools.ts'
import type {ComponentHost} from '../host.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import {isObject} from '../../utils/object.ts'
import {downloadTool} from './download.ts'
import {uploadTool} from './upload.ts'

export class WebComponent extends Component<ComponentContribution> {
  static readonly package = componentDescriptor(new URL("./package.yaml", import.meta.url))
  constructor(_host: ComponentHost, installation: ComponentRecord) {
    super(installation.id)
    const configuration = installation.selection?.configuration ?? {}
    if (!isObject(configuration) || Object.keys(configuration).length) throw new Error('Web has no mutable installation settings')
  }
  start(): ComponentContribution {
    const http = new PublicHttp()
    return {bindings: webTools(this.id, http), bind: context => ({value: {bindings: [downloadTool(this.id, http, context), uploadTool(this.id, http, context)]}})}
  }
}
