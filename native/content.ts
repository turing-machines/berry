import type { ChildLimits } from '../machine/control/limits.ts'
import type { Content } from '../machine/content.ts'
import { address, type Json } from '../machine/memory/value.ts'
import { reference, type Reference } from '../machine/memory/memory.ts'
import type { Target, Outcome, CallReceipt } from '../machine/control/call.ts'
import { Context, type ContextTurn, type ContextRead } from '../machine/context/context.ts'
import {compare} from '../utils/string.ts'
import type {GenerationInput} from '../machine/models/generation.ts'
import {isObject} from '../utils/object.ts'

export type Dependency = Readonly<{ target: Target; permissions: readonly string[]; name?: string; operation?: string; async?: boolean; output?: boolean; limits?: ChildLimits }>
export type ContentBindings = Readonly<{ content: Content; interfaces: ReadonlyMap<string, readonly Dependency[]>; readers: ReadonlySet<string> }>

// Names are provider-facing labels, never binding identity or authority.
export function contentToolName(target: Target, asynchronous = false, output = false): string {
  const logical = target.selection === undefined && /^[a-zA-Z0-9_.-]{1,128}$/.test(target.id) ? target.id : target.definition.name
  const suffix = `${asynchronous ? '_async' : ''}${output ? '_output' : ''}`
  return logical.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64 - suffix.length) + suffix
}

// Authored names stay meaningful in code and configuration. Only the model
// projection encodes names outside the common provider alphabet and bound.
export function modelToolName(name: string, dependency: Dependency): string {
  return /^[a-zA-Z0-9_-]{1,64}$/.test(name) ? name : contentToolName(dependency.target, dependency.async, dependency.output)
}

export function modelTools(tools: ReadonlyMap<string, Dependency>): ReadonlyMap<string, Dependency> {
  const names = modelToolNames(tools)
  const result = new Map<string, Dependency>()
  for (const [logical, dependency] of tools) {
    const name = names.get(logical)!
    result.set(name, {...dependency, name})
  }
  return result
}

export function modelToolNames(tools: ReadonlyMap<string, Dependency>): ReadonlyMap<string, string> {
  const result = new Map<string, string>(), occupied = new Set<string>()
  for (const name of tools.keys()) if (/^[a-zA-Z0-9_-]{1,64}$/.test(name)) {result.set(name, name); occupied.add(name)}
  for (const [logical, dependency] of [...tools].sort(([a], [b]) => compare(a, b))) {
    if (result.has(logical)) continue
    const base = modelToolName(logical, dependency)
    let name = base
    for (let index = 2; occupied.has(name); index++) {
      const suffix = `_${index}`
      name = base.slice(0, 64 - suffix.length) + suffix
    }
    result.set(logical, name); occupied.add(name)
  }
  return result
}

// A ready catalog uses its original operation vocabulary when unambiguous.
// Names are captured with the request; Targets still own identity and authority.
export function catalogTools(catalogs: readonly Dependency[], existing: ReadonlyMap<string, Dependency>): readonly Dependency[] {
  const known = new Set([...existing.values()].map(dependency => address(dependency.target)))
  const candidates = catalogs.filter(dependency => {
    const key = address(dependency.target)
    if (known.has(key)) return false
    known.add(key)
    return true
  }).sort((a, b) => compare(JSON.stringify([a.target.id, a.target.selection ?? '']), JSON.stringify([b.target.id, b.target.selection ?? ''])))
  const counts = new Map<string, number>()
  for (const dependency of candidates) {
    const name = modelToolName(dependency.target.definition.name, dependency)
    counts.set(name, (counts.get(name) ?? 0) + 1)
  }
  const occupied = new Set(existing.keys())
  return candidates.map(dependency => {
    const original = modelToolName(dependency.target.definition.name, dependency)
    const qualified = `${dependency.target.id}_${dependency.operation ?? original}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)
    let name = /^[a-zA-Z0-9_-]{1,64}$/.test(original) && counts.get(original) === 1 && !occupied.has(original) ? original : qualified
    for (let index = 2; occupied.has(name); index++) {
      const suffix = `_${index}`
      name = qualified.slice(0, 64 - suffix.length) + suffix
    }
    occupied.add(name)
    return {...dependency, name}
  })
}

export function contentTools(refs: readonly Reference[], bindings: ContentBindings, permissions: readonly string[]): readonly Dependency[] {
  const tools = new Map<string, Dependency>()
  for (const ref of refs) for (const dependency of bindings.interfaces.get(ref.$ref) ?? []) {
    if (!permissions.includes(dependency.target.id)) continue
    const name = dependency.name ?? contentToolName(dependency.target, dependency.async, dependency.output)
    if (tools.has(name) && address(tools.get(name)!.target) !== address(dependency.target)) throw new Error('Loaded interface name collision')
    tools.set(name, { ...dependency, permissions: dependency.permissions.filter(id => permissions.includes(id)), name })
  }
  return [...tools.values()]
}

export function contentMessages(refs: readonly Reference[], input: GenerationInput, bindings: ContentBindings, permissions: readonly string[], sequence = 0, reads: readonly ContextRead[] = []) {
  // Original exchanges remain exact. A held value needs another presentation
  // only after its complete copy leaves the selected window (including an
  // explicitly derived observation). Inspect the compiled view, not old turns
  // hidden by compaction. Equality never grants an interface or read authority.
  const copies = [
    ...input.turns.flatMap(turn => [...turn.results, ...(turn.notifications ?? [])]),
    ...(input.notifications ?? []),
  ].filter(result => result.outcome.status === 'completed').map(result => result.outcome.content)
  const messages = [...input.turns.flatMap(turn => turn.messages ?? []), ...(input.messages ?? [])].map(message => message.content)
  copies.push(...messages)
  // A presentation is itself retained with the turn that received it, so later
  // requests replay it in place instead of appending it anew: an ephemeral
  // message after every turn made each request differ from the previous one and
  // defeated the provider's prefix cache for the rest of a long position.
  const presented = new Set(messages.flatMap(content => isObject(content) && typeof content.address === 'string' && 'tools' in content ? [content.address] : []))
  return refs.flatMap(ref => {
    if (presented.has(ref.$ref)) return []
    const value = reads.find(read => read.address === ref.$ref)?.value ?? bindings.content.get(ref.$ref)
    const present = copies.some(copy => isObject(copy) && 'address' in copy && 'value' in copy
      && copy.address === ref.$ref && copy.value !== undefined && address(copy.value as Json) === ref.$ref)
    const tools = contentTools([ref], bindings, permissions).map(dependency => ({ ...dependency.target.definition, name: dependency.name! }))
    return [{id: `content:${ref.$ref}:${sequence}`, content: {address: ref.$ref,
      ...(present ? {notice: 'The complete value is already present in the selected history. These are its currently granted callable interfaces.'} : {value}), tools}}]
  })
}

export function retainContent(context: Context, turn: ContextTurn, bindings: ContentBindings,
  offered: ReadonlyMap<string, Dependency>): Context {
  for (const [index, call] of turn.response.calls.entries()) {
    const result = turn.results[index]!.outcome
    const target = offered.get(call.name)?.target.id
    if (target) context = retainContentResult(context, target, result, bindings)
  }
  return context
}

export function retainContentResult(context: Context, target: string, result: Outcome | CallReceipt, bindings: ContentBindings): Context {
  if (!bindings.readers.has(target) || result.status !== 'completed') return context
  const receipt = result.content as {address: string; value: Json; retain: boolean}
  if (!receipt || typeof receipt.retain !== 'boolean' || address(receipt.value) !== receipt.address) throw new Error('Content read does not match its retained address')
  bindings.content.get(receipt.address)
  return context.retain(reference(receipt.address), receipt.retain)
}
