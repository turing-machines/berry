import {Content} from '../memory/content.ts'
import {reference, references} from '../memory/reference.ts'
import {capture, captureWithSize, checkValueBytes, type Value} from '../memory/value.ts'
import type {Executor, SessionResource} from '../control/executor.ts'
import {name} from '../history/name.ts'
import {sameValue} from '../../utils/object.ts'
import {checkPackageOrigin, Contract, type ContractDefinition, type Operation, type PackageOrigin} from './contract.ts'

export type BindingDefinition = ContractDefinition & Readonly<{id: string; body: Value; executor: Executor; resource?: SessionResource;
  packageOrigin?: PackageOrigin; execution?: string; imports?: Readonly<Record<string, string>>; authorize?: (root: string, signal: AbortSignal) => void | Promise<() => void>}>

export type BindingSource = Omit<BindingDefinition, 'executor' | 'execution' | 'body' | 'authorize' | 'resource'> & Readonly<{execution: string | null; pending: boolean; body: Content}>

// A retained descriptor is evidence of the selected graph, never an executor.
type Descriptor = Omit<BindingDefinition, 'executor'> & {executor: null; metadata: Pick<Executor, 'implementation' | 'readsCaller' | 'proposalsOnly' | 'stateScope'>
  releaseRetained?: Executor['releaseRetained']}

export class Binding {
  readonly definition
  readonly body: Content
  readonly #executor: Executor | undefined
  readonly releaseRetained: Executor['releaseRetained']
  readonly resource: SessionResource | undefined
  readonly contract: Contract
  // A native placement can withdraw an effect while its input is streaming.
  // The check stays on the exact accepted provider, outside captured package data.
  readonly authorize: BindingDefinition['authorize']
  #definitionBytes: number | undefined
  #validated = false

  get available(): boolean {return this.#executor !== undefined}
  requireAvailable(): this {
    if (!this.available) throw new Error(`Operation ${this.id} is unavailable on this runtime. Choose an available operation.`)
    return this
  }
  get executor(): Executor {return this.requireAvailable().#executor!}

  get id(): string {return this.definition.id}
  get execution(): string | null {return this.definition.execution}
  get imports(): Readonly<Record<string, string>> {return this.definition.imports}
  get declaredTools() {return this.executor.tools?.(this.body)}
  get toolNames(): readonly string[] {return this.declaredTools ?? Object.keys(this.imports)}

  // A projection of the exact captured contract, never a second tool schema.
  get operation(): Operation {
    const {description, input, output} = this.contract.definition
    return Object.freeze({id: this.id, description, input: input ?? {type: 'object', properties: {}}, output})
  }

  constructor(definition: BindingDefinition | Descriptor, byteLimit: number) {
    const id = definition.id
    if (typeof id !== 'string' || !id) throw new Error('Binding identity is required')
    this.resource = definition.resource
    this.authorize = definition.authorize
    const execution = definition.execution
    if (execution !== undefined && (typeof execution !== 'string' || !execution || execution.length > 128))
      throw new Error('Invalid execution contract')
    this.body = new Content(definition.body, byteLimit)
    if (references(this.body.value).length) throw new Error(`Binding ${id} body cannot contain unresolved content references`)
    for (const content of this.values()) if (content.bytes > byteLimit) throw new Error(`Binding ${id} content exceeds byte limit`)
    this.contract = new Contract(definition, byteLimit)
    const imports = capture(definition.imports ?? {}, byteLimit)
    if (!imports || typeof imports !== 'object' || Array.isArray(imports)
      || Object.entries(imports).some(([name, target]) => !name || typeof target !== 'string' || !target)) {
      throw new Error(`Invalid imports for binding ${id}`)
    }
    // Pin the supplied implementation surface along with its body. A later
    // mutation of the definition cannot redirect an accepted call.
    if (definition.executor) {
      if (definition.executor.observation && (definition.resource || definition.executor.releaseRetained || definition.executor.stateScope !== undefined)) {
        throw new Error(`Observation binding ${id} cannot own resources or state`)
      }
      this.#executor = Object.freeze({execute: definition.executor.execute.bind(definition.executor),
      ...(definition.executor.implementation && {implementation: name(definition.executor.implementation)}),
      ...(definition.executor.proposalsOnly && {proposalsOnly: definition.executor.proposalsOnly} as const),
      ...(definition.executor.observation && {observation: true as const}),
      ...(definition.executor.readsCaller && {readsCaller: true as const}),
      ...(definition.executor.fork && {fork: definition.executor.fork.bind(definition.executor)}),
      ...(definition.executor.forkResult && {forkResult: definition.executor.forkResult.bind(definition.executor)}),
      ...(definition.executor.stateScope !== undefined && {stateScope: name(definition.executor.stateScope)}),
      ...(definition.executor.validate ? {validate: definition.executor.validate.bind(definition.executor)} : {}),
      ...(definition.executor.interruption && {interruption: definition.executor.interruption.bind(definition.executor)}),
      ...(definition.executor.tools && {tools: definition.executor.tools.bind(definition.executor)}),
      ...(definition.executor.observe && {observe: definition.executor.observe.bind(definition.executor)}),
      ...(definition.executor.snapshot && {snapshot: definition.executor.snapshot.bind(definition.executor)}),
      ...(definition.executor.lookup ? {lookup: definition.executor.lookup.bind(definition.executor)} : {}),
      ...(definition.executor.restoreRelease && {restoreRelease: definition.executor.restoreRelease.bind(definition.executor)}),
      ...(definition.executor.releaseRetained && {releaseRetained: definition.executor.releaseRetained.bind(definition.executor)}),
      ...(definition.executor.release && {release: definition.executor.release.bind(definition.executor)})})
    }
    this.releaseRetained = definition.executor ? this.#executor!.releaseRetained : definition.releaseRetained
    const metadata = definition.executor ? this.#executor! : definition.metadata
    const origin = definition.packageOrigin
    if (origin !== undefined) checkPackageOrigin(origin)
    this.definition = Object.freeze({id, execution: execution ?? null, body: reference(this.body.ref),
      ...(origin && {packageOrigin: Object.freeze({...origin})}),
      contract: reference(this.contract.content.ref), imports: imports as Readonly<Record<string, string>>,
      ...(metadata.proposalsOnly === true && {proposalsOnly: true as const}),
      ...(metadata.implementation && {implementation: metadata.implementation}),
      ...(metadata.readsCaller && {readsCaller: true as const}),
      ...(metadata.stateScope !== undefined && {stateScope: metadata.stateScope})})
    Object.freeze(this)
  }

  // Body semantics depend only on this captured executor, body and import names.
  // A replacement is a new Binding even when its serialized definition matches.
  validate(): void {
    if (this.#validated) return
    this.#executor?.validate?.(this.body, Object.freeze(Object.keys(this.imports)))
    this.#validated = true
  }

  definitionBytes(limit: number): number {
    if (this.#definitionBytes === undefined) this.#definitionBytes = captureWithSize(this.definition, limit).bytes
    else checkValueBytes(this.#definitionBytes, limit)
    return this.#definitionBytes
  }

  target(name: string): string {
    // Authored names resolve only in this captured scope, never by ambient
    // installation order or a global binding with a coincidentally equal name.
    if (!Object.hasOwn(this.imports, name)) throw new Error(`Binding ${this.id} has no import ${name}`)
    return this.imports[name]!
  }

  // Historical calls keep the exact contract they accepted. A call that can
  // still execute requires a host contract compatible with its retained one.
  retained(expected: Binding['definition'], contracts: ReadonlyMap<string, Contract>, byteLimit: number, pending: boolean): Binding | undefined {
    if (this.contract.content.ref === expected.contract.$ref) return sameValue(this.definition, expected) ? this : undefined
    const contract = contracts.get(expected.contract.$ref)
    if (!contract || !sameValue({...this.definition, contract: expected.contract}, expected) || pending && !this.contract.acceptsRetained(contract)) return
    return this.#rebind(contract, this.imports, byteLimit)
  }

  withImports(imports: Readonly<Record<string, string>>, byteLimit: number, body: Value = this.body.value): Binding {
    return this.#rebind(this.contract, imports, byteLimit, body)
  }

  #rebind(contract: Contract, imports: Readonly<Record<string, string>>, byteLimit: number, body: Value = this.body.value): Binding {
    return new Binding({
      id: this.id,
      body,
      executor: this.executor,
      ...(this.resource && {resource: this.resource}),
      ...(this.authorize && {authorize: this.authorize}),
      ...(this.definition.packageOrigin && {packageOrigin: this.definition.packageOrigin}),
      ...(this.execution !== null && {execution: this.execution}),
      ...contract.definition,
      imports,
    }, byteLimit)
  }

  values(): Iterable<Content> {return [this.body]}

  read(ref: string): Content {
    if (ref === this.body.ref) return this.body
    throw new Error(`Content is outside binding ${this.id}`)
  }
}
