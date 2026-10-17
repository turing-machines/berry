import {writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {Component} from '../machine/component.ts'
import {componentMeaning, type ComponentRecord} from '../machine/components.ts'
import type {ComponentContent, ComponentContribution} from './contracts.ts'
import type {ComponentHost} from './host.ts'
import {readComponentPackage} from './package.ts'
import {materializeProgram} from '../adapters/workspace/program.ts'

export interface ComponentConstructor {
  new(host: ComponentHost, installation: ComponentRecord, dependencies: ReadonlyMap<string, Component<ComponentContribution>>): Component<ComponentContribution>
}

// Only explicitly trusted exact releases reach this loader. Acquisition never
// imports code. This host profile has host privileges, not guest isolation.
export class ComponentModule {
  readonly #content: ComponentContent
  readonly #record: ComponentRecord
  #artifact: Awaited<ReturnType<typeof materializeProgram>> | undefined
  #opening: Promise<ComponentConstructor> | undefined
  readonly #lifetime = new AbortController()
  #closing: Promise<void> | undefined
  constructor(content: ComponentContent, record: ComponentRecord) {this.#content = content; this.#record = record}
  open(signal: AbortSignal): Promise<ComponentConstructor> {
    if (this.#closing) return Promise.reject(new Error('Component module is closing'))
    return this.#opening ??= this.#open(AbortSignal.any([signal, this.#lifetime.signal]))
  }
  async #open(signal: AbortSignal): Promise<ComponentConstructor> {
    const selected = this.#record.selection
    if (!selected?.enabled || selected.trusted !== true || selected.package.execution !== 'host-module-v1' || !selected.package.release)
      throw new Error('Host module activation requires explicit trust for the selected enabled release')
    const parsed = readComponentPackage(await this.#content.export(selected.package.release.$ref), [])
    if (componentMeaning(parsed.descriptor) !== componentMeaning(selected.package) || parsed.definition.implementation !== 'host-module-v1')
      throw new Error('Host module descriptor differs from the retained release')
    const artifact = this.#artifact = await materializeProgram(ref => this.#content.value(ref), parsed.definition.program.$ref, parsed.definition.entry, false, signal)
    try {
      const sdk = new URL('./sdk.ts', import.meta.url).href
      await writeFile(join(artifact.directory, 'berry-sdk.mjs'), `export * from ${JSON.stringify(sdk)};\n`, {flag: 'wx', mode: 0o400})
      signal.throwIfAborted()
      const loaded: unknown = await import(pathToFileURL(artifact.entry).href)
      signal.throwIfAborted()
      const Type = (loaded as {default?: unknown})?.default
      if (typeof Type !== 'function' || !(Type.prototype instanceof Component)) throw new Error('Host module must export a Component subclass as its default export')
      return Type as ComponentConstructor
    } catch (error) {await artifact.close(); throw error}
  }
  close(): Promise<void> {
    this.#lifetime.abort()
    return this.#closing ??= (async () => {
      await this.#opening?.catch(() => {})
      await this.#artifact?.close()
    })()
  }
}
