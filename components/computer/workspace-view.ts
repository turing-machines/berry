import {address, type Json} from '../../machine/memory/value.ts'
import type {HostChannel} from '../../server/channel.ts'
import {Refusal, type Workspace} from '../../adapters/workspace/workspace.ts'
import {hasKeys} from '../../utils/object.ts'

// The owner's read-only view of the workspace files agents write: the project
// as it is on disk now. Reading records, retains and changes nothing.
export class WorkspaceView implements HostChannel {
  static readonly profile = 'workspace-v1'
  static readonly limit = 1000
  readonly name: string
  readonly #workspace: Workspace

  constructor(component: string, workspace: Workspace) {
    this.name = 'workspace-' + address({component, channel: 'berry.workspace'}).slice(7, 60)
    this.#workspace = workspace
  }

  read(signal: AbortSignal): Promise<Json> {return this.#list('.', signal)}

  async send(value: Json, signal: AbortSignal): Promise<Json> {
    if (!hasKeys(value, ['operation', 'path']) || typeof (value as {path: unknown}).path !== 'string') throw new Refusal('Expected operation and path')
    const {operation, path} = value as {operation: unknown; path: string}
    if (operation === 'list') return this.#list(path, signal)
    if (operation !== 'read') throw new Refusal('Unknown workspace view operation')
    // A file the viewer cannot show as text is an answer about that file.
    try {
      const file = await this.#workspace.read(path, signal)
      return {path, text: file.content, bytes: file.bytes}
    } catch (error) {
      if (error instanceof Refusal) return {path, refused: error.message}
      throw error
    }
  }

  async #list(path: string, signal: AbortSignal): Promise<Json> {
    const {entries, truncated} = await this.#workspace.list(path, WorkspaceView.limit, signal)
    return {path, entries, truncated}
  }

  async *subscribe(signal: AbortSignal): AsyncIterable<Json> {yield await this.read(signal)}
}
