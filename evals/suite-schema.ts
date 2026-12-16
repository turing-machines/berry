import {capture} from '../runtime/memory/value.ts'
import {scenario, type PackageCase} from './scenario.ts'
import {hasKeys, isObject} from '../utils/object.ts'

export type EvaluationCase = Readonly<{scenario: string; input?: Readonly<Record<string, unknown>>}>
export type Suite = Readonly<{description: string; tests?: readonly string[]; cases: readonly EvaluationCase[]}>

export function suite(value: unknown): Suite {
  const data = capture(value, Number.MAX_SAFE_INTEGER)
  if (!isObject(data) || Object.keys(data).some(key => !['description', 'tests', 'cases'].includes(key))
    || typeof data.description !== 'string' || !data.description.trim()
    || !Array.isArray(data.cases) || (!data.cases.length && data.tests === undefined) || data.cases.length > 100)
    throw new Error('A suite requires a description and at least one test or scenario, with at most 100 scenarios')
  if (data.tests !== undefined && (!Array.isArray(data.tests) || !data.tests.length
    || data.tests.some(path => typeof path !== 'string' || !/^[a-z0-9/_-]+\.test\.ts$/.test(path))
    || new Set(data.tests).size !== data.tests.length)) throw new Error('Suite tests must be distinct repository test paths')
  const cases = data.cases.map(item => {
    if (!isObject(item) || Object.keys(item).some(key => !['scenario', 'input'].includes(key))
      || typeof item.scenario !== 'string' || !/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_.-]+\.(?:ts|m?js)$/.test(item.scenario)
      || item.input !== undefined && !isObject(item.input)) throw new Error('Invalid suite case')
    return {scenario: item.scenario, ...(item.input ? {input: item.input} : {})}
  })
  return {description: data.description, ...(data.tests ? {tests: data.tests as string[]} : {}), cases}
}

export function packageCases(value: unknown) {
  if (!hasKeys(value, ['description', 'cases'], ['defaults']) || !isObject(value) || typeof value.description !== 'string' || !value.description.trim() || !isObject(value.cases))
    throw new Error('Declare named cases in evals/suite.json.')
  const defaults = value.defaults === undefined ? {} : value.defaults
  const required = ['run', 'graders', 'modelMode', 'timeoutMs', 'evidenceBytes']
  const optional = ['input', 'parameters', 'fixtures', 'assessmentTimeoutMs', 'description', 'version']
  if (!isObject(defaults) || !hasKeys(defaults, [], [...required, ...optional])) throw new Error('Invalid package case defaults')
  const cases = value.cases, names = Object.keys(cases)
  if (!names.length || names.length > 100) throw new Error('Declare between 1 and 100 package cases')
  function get(id: string) {
    if (!Object.hasOwn(cases, id)) throw new Error('Unknown evaluation case: ' + id)
    const record = cases[id]
    if (!isObject(record)) throw new Error('Invalid package case: ' + id)
    const row: Record<string, unknown> = {...defaults, ...record}
    if (!hasKeys(row, required, optional)
      || row.input !== undefined && !isObject(row.input)
      || row.fixtures !== undefined && (!Array.isArray(row.fixtures) || row.fixtures.some(f => !isObject(f) || !hasKeys(f, ['requirement', 'routine']) || !isObject(f.requirement) || typeof f.routine !== 'string' || !f.routine)))
      throw new Error('Invalid package case: ' + id)
    return scenario({...row, id, description: row.description === undefined ? id : row.description, version: row.version === undefined ? '1' : row.version, boundary: 'api'} as PackageCase, true)
  }
  return {names, get}
}
