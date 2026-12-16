export interface ExtensionContext {
  get<T>(extension: Extension<T>): T
}

export abstract class Extension<T> {
  readonly id: string
  readonly dependencies: readonly Extension<unknown>[]

  constructor(id: string, dependencies: readonly Extension<unknown>[] = []) {
    this.id = id
    this.dependencies = Object.freeze([...dependencies])
  }

  abstract start(context: ExtensionContext, signal: AbortSignal): T | Promise<T>
  abstract close(): Promise<void>
}
