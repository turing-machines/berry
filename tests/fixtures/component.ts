import {Component, type ComponentContext, type ComponentInstance} from '../../machine/component.ts'

type Values<D extends readonly Component<unknown>[]> = {[K in keyof D]: D[K] extends Component<infer T> ? T : never}

// Controlled test behavior belongs here; production components are named classes.
export class TestComponent<T, const D extends readonly Component<unknown>[]> extends Component<T> {
  readonly #action: (values: Values<D>, signal: AbortSignal) => ComponentInstance<T> | Promise<ComponentInstance<T>>
  #instance: ComponentInstance<T> | undefined
  constructor(id: string, dependencies: D, action: (values: Values<D>, signal: AbortSignal) => ComponentInstance<T> | Promise<ComponentInstance<T>>) {
    super(id, dependencies); this.#action = action
  }
  async start(context: ComponentContext, signal: AbortSignal): Promise<T> {
    this.#instance = await this.#action(this.dependencies.map(dependency => context.get(dependency)) as Values<D>, signal)
    return this.#instance.value
  }
  override async close(): Promise<void> {await this.#instance?.close?.()}
}
