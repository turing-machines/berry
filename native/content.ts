import type { ChildLimits } from '../machine/control/limits.ts'
import type { Content } from '../machine/content.ts'
import { address, type Json } from '../machine/memory/value.ts'
import { reference, type Reference } from '../machine/memory/memory.ts'
import type { Target, Outcome, CallReceipt } from '../machine/control/call.ts'
import { Context, type ContextTurn } from '../machine/context/context.ts'
import type {GenerationInput} from '../machine/models/generation.ts'
import {isObject} from '../utils/object.ts'

export type Dependency = Readonly<{ target: Target; permissions: readonly string[]; name?: string; async?: boolean; output?: boolean; limits?: ChildLimits }>
export type ContentBindings = Readonly<{ content: Content; interfaces: ReadonlyMap<string, readonly Dependency[]>; readers: ReadonlySet<string> }>

// Names are provider-facing labels, never binding identity or authority.
export function contentToolName(target: Target, asynchronous = false, output = false): string {
  const logical = /^[a-zA-Z0-9_.-]{1,128}$/.test(target.id) ? target.id : target.definition.name
  const prefix = logical.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 31)
  const identity = asynchronous || output
    ? {target, ...(asynchronous ? {async: true} : {}), ...(output ? {output: true} : {})} : target
  return `${prefix}_${address(identity).slice(7, 39)}`
}

// Authored names stay meaningful in code and configuration. Only the model
// projection encodes names outside the common provider alphabet and bound.
export function modelToolName(name: string, dependency: Dependency): string {
  return /^[a-zA-Z0-9_-]{1,64}$/.test(name) ? name : contentToolName(dependency.target, dependency.async, dependency.output)
}

export function modelTools(tools: ReadonlyMap<string, Dependency>): ReadonlyMap<string, Dependency> {
  const result = new Map<string, Dependency>()
  for (const [logical, dependency] of tools) {
    const name = modelToolName(logical, dependency)
    if (result.has(name)) throw new Error('Offered provider Tool names are ambiguous: ' + name)
    result.set(name, {...dependency, name})
  }
  return result
}

export function contentTools(refs: readonly Reference[], bindings: ContentBindings, permissions: readonly string[]): readonly Dependency[] {
  const tools = new Map<string, Dependency>()
  for (const ref of refs) for (const dependency of bindings.interfaces.get(ref.$ref) ?? []) {
    if (!permissions.includes(dependency.target.id)) continue
    const name = contentToolName(dependency.target, dependency.async, dependency.output)
    if (tools.has(name) && address(tools.get(name)!.target) !== address(dependency.target)) throw new Error('Loaded interface name collision')
    tools.set(name, { ...dependency, permissions: dependency.permissions.filter(id => permissions.includes(id)), name })
  }
  return [...tools.values()]
}

export function contentMessages(refs: readonly Reference[], input: GenerationInput, bindings: ContentBindings, permissions: readonly string[], sequence = 0) {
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
    const value = bindings.content.get(ref.$ref)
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
