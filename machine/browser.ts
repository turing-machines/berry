import {Resource, type ResourceInterface} from './resource.ts'
import type {Tool} from './control/tool.ts'
import type {Binding} from './control/step.ts'

const interfaces = Object.freeze([Object.freeze({name: 'berry.browser', version: 1})])

// A configured browser access scope. Concrete implementations own the context,
// serialized operations and cleanup. A new context is not a resumed old session.
// Tools declare supported operations; a view is an optional host projection.
export abstract class BrowserResource extends Resource {
  readonly #id: string
  readonly #component: string

  protected constructor(component: string, id: string, identity: string) {
    super(identity)
    if (!component.trim() || !id.trim()) throw new Error('Browser resource requires its supplying component and local ID')
    this.#id = id
    this.#component = component
  }

  get id(): string {return this.#id}
  get component(): string {return this.#component}
  get interfaces(): readonly ResourceInterface[] {return interfaces}
  abstract get tools(): readonly Tool[]
  abstract get version(): string
  abstract open(): Promise<this>
  // Release this implementation's use. Destruction of an external context or
  // service requires a separately admitted operation with that explicit meaning.
  abstract close(): Promise<void>

  get bindings(): readonly Extract<Binding, {tool: Tool}>[] {
    return this.tools.map(tool => ({id: tool.definition.name, version: this.version, tool}))
  }
}
