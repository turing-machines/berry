import {Component} from '../../machine/component.ts'
import type {ComponentRecord} from '../../machine/components.ts'
import type {ComponentContribution} from '../contracts.ts'
import type {ComponentHost} from '../host.ts'
import {retainedFileTools} from '../../adapters/workspace/retained-files.ts'
import {isObject} from '../../utils/object.ts'

// An independently selected workspace capability. It adds no process authority,
// persistent inventory or new storage owner and preserves Computer's package.
export class FileContentComponent extends Component<ComponentContribution> {
  static readonly package = {id: 'files', revision: '2', dependencies: [], capabilities: ['retain_file', 'read_file', 'export_file', 'inspect_file'],
    presentation: {name: 'Berry Retained Files', description: 'Retain, inspect, read and restore large workspace files through scoped Content references.', publisher: 'Berry', version: '2', family: 'files'}}
  readonly #host: ComponentHost
  constructor(host: ComponentHost, record: ComponentRecord) {
    super(record.id)
    const configuration = record.selection?.configuration ?? {}
    if (!isObject(configuration) || Object.keys(configuration).length) throw new Error('Retained Files has no installation settings; workspace policy belongs to the host')
    this.#host = host
  }
  start(): ComponentContribution {
    const workspace = this.#host.workspace
    if (!workspace) throw new Error('Retained Files requires a workspace')
    return {bind: ({content}) => {
      if (!content.retain) throw new Error('Retained Files requires incremental Content admission')
      return {value: {bindings: retainedFileTools(workspace, content.retain.bind(content))}}
    }}
  }
}
