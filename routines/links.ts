import {isObject} from '../utils/object.ts'
import type {Json} from '../machine/memory/value.ts'

export type ToolLink = string | Readonly<Record<string, 'async'>>
export type Next = string | Readonly<{
  to?: string
  select?: string
  cases?: Readonly<Record<string, string | null>>
  input?: string | Readonly<Record<string, string>>
}>

export function toolNames(source: {tools?: readonly ToolLink[]}): string[] {
  return (source.tools ?? []).map(link => typeof link === 'string' ? link : Object.keys(link)[0]!)
}
export function asynchronous(source: {tools?: readonly ToolLink[]}, name: string): boolean {
  return (source.tools ?? []).some(link => typeof link !== 'string' && Object.hasOwn(link, name))
}
export function validateTools(tools: unknown): asserts tools is readonly ToolLink[] {
  if (!Array.isArray(tools) || tools.some(link => typeof link === 'string' ? !link.trim()
    : !isObject(link) || Object.keys(link).length !== 1 || !Object.keys(link)[0]?.trim() || Object.values(link)[0] !== 'async')
    || new Set(toolNames({tools})).size !== tools.length) throw new Error('Tools require distinct names or single name: async entries')
}
export function mapTools(links: readonly ToolLink[], resolve: (name: string, index: number) => string): ToolLink[] {
  return links.map((link, index) => typeof link === 'string' ? resolve(link, index)
    : {[resolve(Object.keys(link)[0]!, index)]: 'async'})
}
export function nextNames(next?: Next): string[] {
  return next === undefined ? [] : typeof next === 'string' ? [next] : next.to ? [next.to] : Object.values(next.cases!).filter((v): v is string => v !== null)
}
export function validateNext(next: unknown): asserts next is Next {
  if (typeof next === 'string' && next.trim()) return
  if (!isObject(next) || Object.keys(next).some(k => !['to','select','cases','input'].includes(k))) throw new Error('Invalid continuation')
  if (typeof next.to === 'string' && next.to.trim()) {
    if (next.select !== undefined || next.cases !== undefined) throw new Error('Continuation cannot combine to and select')
  } else if (next.to !== undefined || typeof next.select !== 'string' || !next.select.startsWith('/')
    || !isObject(next.cases) || !Object.keys(next.cases).length
    || Object.values(next.cases).some(v => v !== null && (typeof v !== 'string' || !v.trim()))) throw new Error('Continuation requires to or select and cases')
  if (next.input !== undefined && (typeof next.input === 'string' ? !next.input.startsWith('/')
    : !isObject(next.input) || Object.values(next.input).some(v => typeof v !== 'string' || !v.startsWith('/')))) throw new Error('Continuation input requires JSON pointers')
}
export function mapNext(next: Next, resolve: (name: string) => string): Next {
  return typeof next === 'string' ? resolve(next) : {...next,
    ...(next.to ? {to: resolve(next.to)} : {cases: Object.fromEntries(Object.entries(next.cases!).map(([key,value]) => [key,value === null ? null : resolve(value)]))})}
}
function select(value: Json, pointer: string): Json {
  let result = value
  for (const token of pointer.slice(1).split('/')) {
    if (/~(?:[^01]|$)/.test(token)) throw new Error('Invalid continuation JSON pointer')
    const key = token.replace(/~1/g,'/').replace(/~0/g,'~')
    if (!result || typeof result !== 'object' || !Object.hasOwn(result,key)) throw new Error('Missing continuation input at ' + pointer)
    result = (result as Record<string, Json>)[key]!
  }
  return result
}
export function continuation(next: Next, input: Json | undefined, output: Json): {name: string; args: Json} | undefined {
  const values = {...(input === undefined ? {} : {input}), output}
  let name: string | null
  if (typeof next === 'string') name = next
  else if (next.to) name = next.to
  else {
    const label = select(values,next.select!)
    if (typeof label !== 'string' || !Object.hasOwn(next.cases!,label)) throw new Error('Continuation result does not select an offered connection')
    name = next.cases![label]!
  }
  if (name === null) return undefined
  const mapping = typeof next === 'string' ? undefined : next.input
  const args = mapping === undefined ? output : typeof mapping === 'string' ? select(values,mapping)
    : Object.fromEntries(Object.entries(mapping).map(([key,path]) => [key,select(values,path)]))
  return {name,args}
}
