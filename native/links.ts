import type { ChildLimits } from '../machine/control/limits.ts'
import {hasKeys, isObject} from '../utils/object.ts'
import type {Json} from '../machine/memory/value.ts'
import {UnavailableBinding} from '../machine/control/bindings.ts'
import {evaluate, choose, validateValue, validatePath, type ValueExpression} from './values.ts'

export type Presentation = Readonly<{when: 'accepted' | 'completed'; value: ValueExpression}>
export type Connection = Readonly<{async?: true; output?: true; limits?: ChildLimits; presentation?: Presentation}>
export type ToolSelection = readonly string[]
type ToolOptions = Connection & Readonly<{allow?: ToolSelection}>
export const connectionFields = Object.freeze(['async', 'output', 'limits', 'presentation', 'allow'])
const limitFields = Object.freeze(['calls', 'steps', 'concurrency', 'timeout'])
// A connection may give the child an allowance of its own; the machine bounds
// it by the caller's limits at admission. Here only the shape is checked.
const validConnectionOption = (key: string, value: unknown): boolean => key === 'allow'
  ? Array.isArray(value) && value.length <= 4096
    && value.every(id => typeof id === 'string' && id.length > 0 && id.length <= 512 && !id.includes('\0')) && new Set(value).size === value.length
  : key === 'presentation'
  ? isObject(value) && hasKeys(value, ['value', 'when'])
    && ['accepted', 'completed'].includes(String(value.when)) && validPresentationValue(value.value)
  : key === 'limits'
  ? isObject(value) && limitFields.every(field => Number.isSafeInteger(value[field]) && (value[field] as number) >= (field === 'calls' ? 0 : 1))
    && Object.keys(value).every(field => limitFields.includes(field))
  : value === true
export const nextFields = Object.freeze(['to', 'select', 'cases', 'input', 'output'])
export type ToolLink = string | Readonly<Record<string, 'async' | ToolOptions>>
export type Next = string | Readonly<{
  to?: string
  select?: string
  cases?: Readonly<Record<string, string | null>>
  output?: true
  input?: ValueExpression
}>

export function toolNames(source: {tools?: readonly ToolLink[]}): string[] {
  return (source.tools ?? []).map(link => typeof link === 'string' ? link : Object.keys(link)[0]!)
}
export function connection(source: {tools?: readonly ToolLink[]}, name: string): Connection {
  const {presentation: _presentation, allow: _allow, ...execution} = connectionOptions(source, name)
  return execution
}
export function connectionPresentation(source: {tools?: readonly ToolLink[]}, name: string): Presentation | undefined {
  return connectionOptions(source, name).presentation
}
export function toolSelection(source: {tools?: readonly ToolLink[]}): ToolSelection | undefined {
  return connectionOptions(source, 'load_tool').allow
}
function connectionOptions(source: {tools?: readonly ToolLink[]}, name: string): ToolOptions {
  const link = source.tools?.find(link => typeof link !== 'string' && Object.hasOwn(link, name))
  const options = typeof link === 'object' ? link[name] : undefined
  return options === 'async' ? {async: true} : options ?? {}
}
function validPresentationValue(value: unknown): boolean {validateValue(value); return true}
export function validateTools(tools: unknown): asserts tools is readonly ToolLink[] {
  if (!Array.isArray(tools)) throw new Error('Tools require an array of distinct connections')
  for (const link of tools) {
    if (typeof link === 'string' && link.trim()) {
      if (link === 'load_tool') throw new UnavailableBinding('load_tool is supplied by the workflow; declare only an optional allow list to narrow it')
      continue
    }
    if (!isObject(link) || Object.keys(link).length !== 1 || !Object.keys(link)[0]?.trim()) throw new Error('A tool connection requires one target name')
    const name = Object.keys(link)[0]!, options = Object.values(link)[0]
    if (name === 'load_tool' && (!isObject(options) || !Array.isArray(options.allow))) throw new UnavailableBinding('load_tool is supplied by the workflow; declare only an optional allow list to narrow it')
    if (options === 'async') continue
    if (isObject(options) && options.allow !== undefined && name !== 'load_tool') throw new Error('allow belongs to the native load_tool reader')
    if (!isObject(options) || !Object.keys(options).length || Object.entries(options).some(([key, value]) => !connectionFields.includes(key) || !validConnectionOption(key, value))) throw new Error('Tool connection options are async:true and output:true')
    if(options.async===true && isObject(options.presentation) && options.presentation.when==='completed')throw new Error('Completed presentation requires a synchronous connection; async work declares its accepted presentation')
  }
  if (new Set(toolNames({tools})).size !== tools.length) throw new Error('Tools require distinct target names')
}
export function mapTools(links: readonly ToolLink[], resolve: (name: string, index: number) => string): ToolLink[] {
  return links.map((link, index) => typeof link === 'string' ? resolve(link, index)
    : {[resolve(Object.keys(link)[0]!, index)]: Object.values(link)[0]!})
}
export function nextNames(next?: Next): string[] {
  return next === undefined ? [] : typeof next === 'string' ? [next] : next.to ? [next.to] : Object.values(next.cases!).filter((v): v is string => v !== null)
}
export function validateNext(next: unknown): asserts next is Next {
  if (typeof next === 'string' && next.trim()) return
  if (!isObject(next) || Object.keys(next).some(k => !nextFields.includes(k))) throw new Error('Invalid continuation')
  if (typeof next.to === 'string' && next.to.trim()) {
    if (next.select !== undefined || next.cases !== undefined) throw new Error('Continuation cannot combine to and select')
  } else if (next.to !== undefined || typeof next.select !== 'string'
    || !isObject(next.cases) || !Object.keys(next.cases).length
    || Object.values(next.cases).some(v => v !== null && (typeof v !== 'string' || !v.trim()))) throw new Error('Continuation requires to or select and cases')
  if (next.output !== undefined && next.output !== true) throw new Error('Continuation output must be true')
  if (next.select !== undefined) validatePath(next.select)
  if (next.input !== undefined) validateValue(next.input)
}
export function mapNext(next: Next, resolve: (name: string) => string): Next {
  return typeof next === 'string' ? resolve(next) : {...next,
    ...(next.to ? {to: resolve(next.to)} : {cases: Object.fromEntries(Object.entries(next.cases!).map(([key,value]) => [key,value === null ? null : resolve(value)]))})}
}
export function continuation(next: Next, input: Json | undefined, output: Json): {name: string; args: Json} | undefined {
  const values = {...(input === undefined ? {} : {input}), output}
  let name: string | null
  if (typeof next === 'string') name = next
  else if (next.to) name = next.to
  else name = choose(values, next.select!, next.cases!)
  if (name === null) return undefined
  const mapping = typeof next === 'string' ? undefined : next.input
  const args = mapping === undefined ? output : evaluate(mapping, values)
  return {name,args}
}
