import type { Content } from '../machine/content.ts'
import { address, type Json } from '../machine/memory/value.ts'
import { reference, type Reference } from '../machine/memory/memory.ts'
import type { Target } from '../machine/control/call.ts'
import { Context, type ContextTurn } from '../machine/context/context.ts'

export type Dependency = Readonly<{ target: Target; permissions: readonly string[]; name?: string; async?: boolean; output?: boolean }>
export type ContentBindings = Readonly<{ content: Content; interfaces: ReadonlyMap<string, readonly Dependency[]>; readers: ReadonlySet<string> }>

// Names are provider-facing labels, never binding identity or authority.
export const contentToolName = (target: Target, asynchronous = false, output = false): string => `tool_${address(asynchronous || output
  ? {target, ...(asynchronous ? {async: true} : {}), ...(output ? {output: true} : {})} : target).slice(7, 39)}`

export function contentTools(refs: readonly Reference[], bindings: ContentBindings, permissions: readonly string[]): readonly Dependency[] {
  const tools = new Map<string, Dependency>()
  for (const ref of refs) for (const dependency of bindings.interfaces.get(ref.$ref) ?? []) {
    if (!permissions.includes(dependency.target.id) || dependency.permissions.some(id => !permissions.includes(id))) continue
    const name = contentToolName(dependency.target, dependency.async, dependency.output)
    if (tools.has(name) && address(tools.get(name)!.target) !== address(dependency.target)) throw new Error('Loaded interface name collision')
    tools.set(name, { ...dependency, name })
  }
  return [...tools.values()]
}

export function contentMessages(context: Context, bindings: ContentBindings, permissions: readonly string[]) {
  return context.references.map(ref => ({ id: `content:${ref.$ref}`, content: {
    address: ref.$ref, value: bindings.content.get(ref.$ref),
    tools: contentTools([ref], bindings, permissions).map(dependency => ({ ...dependency.target.definition, name: dependency.name! })),
  } }))
}

export function retainContent(context: Context, turn: ContextTurn, bindings: ContentBindings,
  offered: ReadonlyMap<string, Dependency>): Context {
  for (const [index, call] of turn.response.calls.entries()) {
    const result = turn.results[index]!.outcome
    const target = offered.get(call.name)?.target.id
    if (!target || !bindings.readers.has(target) || result.status !== 'completed') continue
    const receipt = result.content as { address: string; value: Json; retain: boolean }
    if (!receipt || typeof receipt.retain !== 'boolean' || address(receipt.value) !== receipt.address) throw new Error('Content read does not match its retained address')
    bindings.content.get(receipt.address)
    context = context.retain(reference(receipt.address), receipt.retain)
  }
  return context
}
