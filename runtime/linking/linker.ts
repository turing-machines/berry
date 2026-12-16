import {RetainedBindingUnavailable} from './retained-binding-unavailable.ts'
import {Binding, type BindingDefinition, type BindingSource} from './binding.ts'
import {Linkage, type RetainedLinkage} from './linkage.ts'
import {Content} from '../memory/content.ts'
import type {Contract} from './contract.ts'
import {logError, type Logger} from '../../utils/log.ts'
import {sameValue} from '../../utils/object.ts'

export type Loaded = Readonly<{bindings: readonly BindingDefinition[]; close?(signal: AbortSignal): Promise<void>}>
export type Loading = Readonly<{
  // The host owns partial acquisitions until this returns, then the session
  // owns their release. Implementations must honor cancellation and join cleanup.
  open(sources: readonly BindingSource[], signal: AbortSignal): Promise<Loaded>}>

export class Linker {
  #bindings = {local: new Map<string, Binding>(), get: (_id: string): Binding | undefined => undefined}
  readonly #byteLimit: number
  readonly #log: Logger | undefined
  readonly #loading: Loading | undefined

  readonly #native: ReadonlyMap<string, () => Binding>

  constructor(definitions: readonly BindingDefinition[], byteLimit: number, log?: Logger, loading?: Loading, native: readonly BindingDefinition[] = []) {
    this.#byteLimit = byteLimit
    this.#log = log?.scope('linking')
    this.#loading = loading && Object.freeze({open: loading.open.bind(loading)})
    // A native descriptor reserves its name. Compile its contract only when
    // a selected graph reaches it, including when restoring an original Call.
    this.#native = indexBindings(native, definition => {
      let binding: Binding | undefined
      return () => binding ??= new Binding(definition, byteLimit)
    })
    this.prepare(definitions)()
  }

  // Validate before swapping the base table. Admitted calls keep their Linkage.
  prepare(definitions: readonly (BindingDefinition | string)[]): () => void {
    const next = this.#table(definitions)
    return () => {this.#bindings = next}
  }

  #table(definitions: readonly (BindingDefinition | string)[]) {
    // An identity retains the immutable binding already selected in this table.
    // Only an explicit definition can replace an implementation.
    const table = indexBindings(definitions, definition => {
      if (typeof definition !== 'string') return new Binding(definition, this.#byteLimit)
      const previous = this.#bindings.get(definition)
      if (!previous) throw new Error('Unknown execution binding: ' + definition)
      return previous
    }, this.#native)
    return {local: table, get: (id: string) => table.get(id) ?? this.#native.get(id)?.()}
  }

  // An explicitly supplied table is private to this capture. Admission does
  // not publish temporary names, including while other sessions are starting.
  link(root: string, definitions?: readonly (BindingDefinition | string)[]): Linkage {
    try {
      const table = definitions ? this.#table(definitions) : this.#bindings
      return Linkage.prepare(root, table, this.#byteLimit).capture()
    } catch (error) {
      this.#log?.emit('warn', 'linkage.refused', {targetId: root, outcome: 'refused'})
      throw error
    }
  }

  contract(id: string) {return this.#bindings.get(id)?.contract}

  // Only the physical owner can relinquish an admitted external use.
  // Looking up this hook never loads the executable or its dependencies.
  retainedRelease(original: Binding['definition'], required: boolean | undefined) {
    const id = original.id, body = original.body.$ref
    const owner = this.#bindings.get(id)
    // Executable source can disappear. An opaque native call without a
    // custody receipt still needs its supplier to attest whether it held a use.
    if (!required && original.execution !== null && !owner?.executor.releaseRetained) return
    if (owner && owner.body.ref !== body && owner.executor.restoreRelease) {
      const release = owner.executor.restoreRelease(body)
      if (release) return release
    }
    if (owner?.body.ref !== body || required && !owner.executor.releaseRetained) return null
    return owner.executor.releaseRetained
  }

  async restore(graph: RetainedLinkage, contents: {
    contracts: ReadonlyMap<string, Contract>
    usage: ReadonlyMap<Binding['definition'], 'settled' | 'pending'>
    read(refs: Iterable<string>): Promise<ReadonlyMap<string, Content>>
  }, signal: AbortSignal, adopt: (close: NonNullable<Loaded['close']>) => void, updates: Map<string, Binding> | undefined, loadedBindings: Map<string, Binding>): Promise<Linkage> {
    signal.throwIfAborted()
    const content = Content.verify(graph.content, this.#byteLimit)
    const bindings = new Map<string, Binding>()
    const missing: {item: Binding['definition']; changed: boolean}[] = []
    const match = (item: Binding['definition'], current: Binding) => {
      const pending = contents.usage.get(item) === 'pending'
      const binding = current.retained(item, contents.contracts, this.#byteLimit, pending)
      if (!binding) return false
      bindings.set(item.id, binding)
      if (!pending && binding !== current) updates?.set(item.id, current)
      return true
    }
    for (const item of graph.bindings.values()) {
      const current = this.#bindings.get(item.id)
      if (current && match(item, current)) continue
      const loaded = loadedBindings.get(item.id)
      if (loaded && match(item, sameValue(loaded.imports, item.imports) ? loaded : loaded.withImports(item.imports, this.#byteLimit))) continue
      missing.push({item, changed: !!(current || loaded)})
    }
    // Verify every admitted body before asking the host to acquire dependencies.
    const bodies = await contents.read(new Set(Array.from(graph.bindings.values(), item => item.body.$ref)))
    signal.throwIfAborted()
    if (missing.length) {
      const sources = missing.map(({item}) => Object.freeze({
        id: item.id, execution: item.execution, pending: contents.usage.get(item) === 'pending',
        ...contents.contracts.get(item.contract.$ref)!.definition,
        ...(item.packageOrigin && {packageOrigin: item.packageOrigin}), body: bodies.get(item.body.$ref)!, imports: item.imports,
      }))
      const loaded: Loaded = this.#loading ? await this.#loading.open(Object.freeze(sources), signal) : {bindings: []}
      if (loaded.close) {
        const close = loaded.close.bind(loaded)
        adopt(async signal => {
          const operation = this.#log?.start('linkage.release', {valueId: content.ref})
          try {await close(signal); operation?.end('debug', {outcome: 'released'})}
          catch (error) {operation?.end('error', {outcome: 'unconfirmed', ...logError(error)}); throw error}
        })
      }
      signal.throwIfAborted()
      const supplied = indexBindings(loaded.bindings, definition => new Binding(definition, this.#byteLimit))
      for (const {item, changed} of missing) {
        const current = supplied.get(item.id)
        if (current && match(item, current)) {
          supplied.delete(item.id)
          loadedBindings.set(item.id, current)
          continue
        }
        // Keep an uncalled, withdrawn native import in the graph hash only.
        // Never replace an admitted call, a package or a changed implementation.
        if (!current && !changed && item.execution === null && !item.packageOrigin && item.id !== graph.root && !contents.usage.has(item)) {
          const binding = new Binding({id: item.id, body: bodies.get(item.body.$ref)!.value, imports: item.imports,
            ...contents.contracts.get(item.contract.$ref)!.definition, executor: null, metadata: item}, this.#byteLimit)
          bindings.set(item.id, binding)
          this.#log?.emit('info', 'linkage.unavailable', {targetId: item.id, valueId: content.ref, phase: 'restore', outcome: 'skipped'})
          continue
        }
        this.#log?.emit('warn', 'linkage.refused', {targetId: item.id, valueId: content.ref, phase: 'restore', outcome: 'refused'})
        throw new RetainedBindingUnavailable(item.id, current || changed ? 'changed' : 'missing')
      }
      if (supplied.size) throw new Error('Host supplied an unrelated execution binding')
    }
    const linkage = Linkage.prepare(graph.root, bindings, this.#byteLimit).capture()
    if (linkage.content.ref !== content.ref) throw new Error('Restored linkage does not match its retained content identity')
    signal.throwIfAborted()
    return linkage
  }

}

// An ID selects one implementation within its table. Array order cannot
// choose between competing registrations, including during recovery.
function indexBindings<D extends string | BindingDefinition, T>(definitions: readonly D[], create: (definition: D) => T, reserved?: ReadonlyMap<string, unknown>) {
  const table = new Map<string, T>()
  for (const definition of definitions) {
    const id = typeof definition === 'string' ? definition : definition.id
    if (table.has(id) || reserved?.has(id)) throw new Error(`Duplicate binding identity: ${id}`)
    table.set(id, create(definition))
  }
  return table
}
