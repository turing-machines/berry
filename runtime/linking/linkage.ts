import {isReference} from '../memory/reference.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import type {Binding} from './binding.ts'
import {checkPackageOrigin} from './contract.ts'
import {Content} from '../memory/content.ts'
import {captureWithSize, checkValueBytes} from '../memory/value.ts'
import {name} from '../history/name.ts'

export type RetainedLinkage = Readonly<{content: Content; root: string; bindings: ReadonlyMap<string, Binding['definition']>}>

const decodedLinkages = new WeakMap<Content, RetainedLinkage>()

function descriptor(root: string, bindings: readonly Binding['definition'][]) {return {root, bindings}}

// A session pins the entire reachable graph before its first effect, including
// dependencies that its continuation has not called yet. Recursion between
// bindings is valid; each immutable definition is retained once.
export class Linkage {
  readonly root: string
  readonly content: Content
  readonly values: readonly Content[]
  readonly #bindings = new Map<string, Binding>()

  // Inspection and restoration must agree on the exact graph before a host
  // can acquire executors or expose an unrelated binding.
  static decode(content: Content, byteLimit: number): RetainedLinkage {
    content = Content.verify(content, byteLimit)
    const cached = decodedLinkages.get(content)
    if (cached) return cached
    const {value} = content
    if (!isObject(value) || !hasKeys(value, ['root', 'bindings']) || typeof value.root !== 'string' || !Array.isArray(value.bindings))
      throw new Error('Invalid retained linkage')
    const bindings = new Map<string, Binding['definition']>()
    let previous = ''
    for (const item of value.bindings) {
      if (!hasKeys(item, ['id', 'execution', 'body', 'contract', 'imports'], ['stateScope', 'readsCaller', 'implementation', 'proposalsOnly', 'packageOrigin']) || typeof item.id !== 'string' || !item.id
        || item.proposalsOnly !== undefined && item.proposalsOnly !== true
        || item.readsCaller !== undefined && item.readsCaller !== true
        || !isReference(item.body) || !isReference(item.contract) || !isObject(item.imports)
        || item.execution !== null && (typeof item.execution !== 'string' || !item.execution || item.execution.length > 128))
        throw new Error('Invalid retained binding')
      if (item.packageOrigin !== undefined) checkPackageOrigin(item.packageOrigin)
      if (item.implementation !== undefined) name(item.implementation)
      if (item.stateScope !== undefined) name(item.stateScope)
      if (previous >= item.id) throw new Error('Invalid retained binding order or duplicate binding')
      previous = item.id
      bindings.set(item.id, item as Binding['definition'])
    }
    const reachable = new Set([value.root])
    for (const id of reachable) {
      const binding = bindings.get(id)
      if (!binding) throw new Error('Retained dependency is unavailable')
      for (const [name, target] of Object.entries(binding.imports)) {
        if (!name || typeof target !== 'string' || !target) throw new Error('Invalid retained import')
        reachable.add(target)
      }
    }
    if (reachable.size !== bindings.size) throw new Error('Unrelated retained binding')
    const decoded: RetainedLinkage = Object.freeze({content, root: value.root, bindings})
    decodedLinkages.set(content, decoded)
    return decoded
  }

  static prepare(root: string, supplied: Pick<ReadonlyMap<string, Binding>, 'get'>, byteLimit: number) {
    const first = supplied.get(root)
    if (!first) throw new Error(`Unknown execution binding: ${root}`)
    const pending = [first]
    const selected = new Map<string, Binding>()
    let bytes = 0
    while (pending.length) {
      const binding = pending.pop()!, id = binding.id
      if (selected.has(id)) continue
      selected.set(id, binding)
      bytes += binding.definitionBytes(byteLimit)
      if (bytes > byteLimit) throw new Error('Linkage exceeds byte limit')
      for (const [name, target] of Object.entries(binding.imports)) {
        if (selected.has(target)) continue
        const child = supplied.get(target)
        if (!child) throw new Error(`Cannot link ${root}: ${id} imports ${name} -> ${target}`)
        pending.push(child)
      }
    }
    // Each definition adds its canonical bytes and one comma after the first.
    // Refuse an oversized selection before invoking any executor's validator.
    const envelope = captureWithSize(descriptor(root, []), byteLimit)
    checkValueBytes(envelope.bytes + bytes + selected.size - 1, byteLimit)
    const bindings = [...selected.values()]
    for (const binding of bindings) {
      try {binding.validate()} catch (cause) {
        throw new Error(`Cannot link ${root}: invalid execution binding ${binding.id}: ${cause instanceof Error ? cause.message : 'Unsupported body'}`, {cause})
      }
    }
    return {
      bindings: Object.freeze(bindings),
      capture: () => new Linkage(root, bindings, byteLimit),
    }
  }

  private constructor(root: string, bindings: readonly Binding[], byteLimit: number) {
    this.root = root
    const definitions = []
    const values = new Map<string, Content>()
    for (const binding of bindings) {
      this.#bindings.set(binding.id, binding)
      definitions.push(binding.definition)
      for (const content of binding.values()) values.set(content.ref, content)
      values.set(binding.contract.content.ref, binding.contract.content)
    }
    definitions.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    this.content = new Content(descriptor(root, definitions), byteLimit)
    this.values = Object.freeze([this.content, ...values.values()])
    Object.freeze(this)
  }

  select(root: string, byteLimit: number): Linkage {
    return root === this.root ? this : Linkage.prepare(root, this.#bindings, byteLimit).capture()
  }

  get(id: string): Binding | undefined {return this.#bindings.get(id)}

  get bindings(): ReadonlyMap<string, Binding> {return this.#bindings}

  resolve(id: string): Binding {
    const binding = this.#bindings.get(id)
    if (!binding) throw new Error(`Binding ${id} is outside the selected linkage`)
    return binding.requireAvailable()
  }

  import(owner: string, name: string): Binding {return this.resolve(this.resolve(owner).target(name))}
}
