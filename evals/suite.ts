import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {scenario} from './scenario.ts'
import {sourcePath} from './snapshot.ts'
import {immutable} from '../machine/memory/value.ts'
import {isObject} from '../utils/object.ts'
import type {EvaluationCase} from './runner.ts'

export type Suite = Readonly<{description: string; tests?: readonly string[]; cases: readonly EvaluationCase[]}>

export function suite(value: unknown): Suite {
  const data = immutable(value)
  if (!isObject(data) || Object.keys(data).some(key => !['description', 'tests', 'cases'].includes(key))
    || typeof data.description !== 'string' || !data.description.trim()
    || !Array.isArray(data.cases) || !data.cases.length || data.cases.length > 100)
    throw new Error('A suite requires a description and 1–100 scenario cases')
  if (data.tests !== undefined && (!Array.isArray(data.tests) || !data.tests.length
    || data.tests.some(path => typeof path !== 'string' || !/^(tests|machine|adapters|components|native|utils)\/[a-z0-9/_-]+\.test\.ts$/.test(path))
    || new Set(data.tests).size !== data.tests.length)) throw new Error('Suite tests must be distinct repository test paths')
  const cases = data.cases.map(item => {
    if (!isObject(item) || Object.keys(item).some(key => !['scenario', 'input'].includes(key))
      || typeof item.scenario !== 'string' || !/^evals\/(scenarios|fixtures)\/[a-z0-9/_-]+\.ts$/.test(item.scenario)
      || item.input !== undefined && !isObject(item.input)) throw new Error('Invalid suite case')
    return {scenario: item.scenario, ...(item.input ? {input: item.input} : {})}
  })
  return {description: data.description, ...(data.tests ? {tests: data.tests as string[]} : {}), cases}
}

export async function readSuite(root: string, path: string): Promise<Suite> {
  return suite(JSON.parse(await readFile(join(root, sourcePath(root, path)), 'utf8')))
}

export function selectCases(selected: Suite, paths?: readonly string[]): Suite {
  if (!paths) return selected
  if (!paths.length || new Set(paths).size !== paths.length || paths.some(path => !selected.cases.some(item => item.scenario === path)))
    throw new Error('Select distinct scenario paths from the declared suite')
  return {...selected, cases: selected.cases.filter(item => paths.includes(item.scenario))}
}

// Repository scenarios are trusted executable code. Planning calls no run() or
// grader, opens no machine and supplies no provider credentials to a subject.
export async function planSuite(root: string, selected: Suite) {
  for (const path of selected.tests ?? []) await readFile(join(root, path))
  const cases = []
  for (const item of selected.cases) {
    const definition = scenario((await import(pathToFileURL(join(root, item.scenario)).href)).default)
    if (definition.modelMode === 'live') throw new Error('Controlled suites cannot include live models; use the budgeted nightly runner: ' + item.scenario)
    cases.push({...item, id: definition.id, boundary: definition.boundary, modelMode: definition.modelMode,
      timeoutMs: definition.timeoutMs, resources: definition.resources ?? [],
      graders: definition.graders.filter(grader => grader.required).map(grader => grader.id)})
  }
  return {description: selected.description, tests: selected.tests, cases, desktop: cases.some(item => item.boundary === 'desktop'),
    maximumTrialMs: cases.reduce((total, item) => total + item.timeoutMs, 0), providerCredentials: false, retries: 0}
}
