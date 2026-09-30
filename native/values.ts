import {isObject} from '../utils/object.ts'
import {SingularPath} from '../utils/json-path.ts'
import type {Json} from '../machine/memory/value.ts'

// Native value expressions. They describe data, independently of the producer
// (model, code or Tool) and never invoke a target or confer authority.
export type ValueExpression = Json

function select(value: Json, path: string): Json {
  const result = new SingularPath(path).select(value)
  if (result === undefined) throw new Error('Missing connection value at ' + path)
  return result as Json
}

export function validatePath(value: unknown): asserts value is string {
  new SingularPath(value)
}

export function validateValue(value: unknown, depth = 0): asserts value is ValueExpression {
  if (depth > 64) throw new Error('Connection value exceeds 64 levels')
  if (typeof value === 'string') { validatePath(value); return }
  if (value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return
  if (Array.isArray(value)) { value.forEach(item => validateValue(item, depth + 1)); return }
  if (!isObject(value)) throw new Error('Invalid connection value')
  if (Object.hasOwn(value, '$literal')) {
    if (Object.keys(value).length !== 1) throw new Error('$literal must be the only field')
    return // The source reader already admits finite JSON.
  }
  if (Object.hasOwn(value, 'select')) {
    if (Object.keys(value).some(key => !['select', 'cases'].includes(key)) || !isObject(value.cases) || !Object.keys(value.cases).length) throw new Error('select requires a nonempty cases mapping')
    validatePath(value.select)
    Object.values(value.cases).forEach(item => validateValue(item, depth + 1))
    return
  }
  if (Object.keys(value).some(key => key.startsWith('$'))) throw new Error('Unknown connection value operator; use $literal for literal data')
  Object.values(value).forEach(item => validateValue(item, depth + 1))
}

export function choose<T>(scope: Json, path: string, cases: Readonly<Record<string, T>>): T {
  const label = select(scope, path)
  if (typeof label !== 'string' || !Object.hasOwn(cases, label)) throw new Error('Connection value does not select an offered case')
  return cases[label]!
}

export function evaluate(value: ValueExpression, scope: Json): Json {
  if (typeof value === 'string') return select(scope, value)
  if (!value || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(item => evaluate(item, scope))
  const object = value as Readonly<Record<string, ValueExpression>>
  if (Object.hasOwn(object, '$literal')) return object.$literal as Json
  if (Object.hasOwn(object, 'select')) {
    return evaluate(choose(scope, object.select as string, object.cases as Record<string, ValueExpression>), scope)
  }
  return Object.fromEntries(Object.entries(object).map(([key, item]) => [key, evaluate(item, scope)]))
}
