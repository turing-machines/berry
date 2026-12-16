import {access, constants, readFile, realpath, stat} from 'node:fs/promises'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {PackageDirectory} from '../adapters/files/archive.ts'
import {scenario} from './scenario.ts'
import {sourcePath} from './source.ts'
import {packageCases, suite, type Suite} from './suite-schema.ts'

import {evaluationDirectory} from '../host/package-manifest.ts'
const suiteFile = 'suite.json'

export async function capturePackageSuite(path: string, signal: AbortSignal, _scope: 'cases' | 'evaluation') {
  signal.throwIfAborted()
  const root = await realpath(path), directory = join(root, evaluationDirectory)
  let suiteText: string
  try {
    suiteText = await readFile(join(directory, suiteFile), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Missing evaluation suite. Create evals/suite.json in the agent package.', {cause: error})
    throw error
  }
  const declarations = new PackageDirectory(directory)
  const cases = packageCases(JSON.parse(suiteText))
  return {root, declarations, declared: cases.names.map(cases.get)}
}

export async function listPackageCases(path: string, signal: AbortSignal) {
  const {declared} = await capturePackageSuite(path, signal, 'cases')
  return declared.map(row => row.id)
}

// Public cases are retained data. Only repository qualification loads native drivers.
export async function readPackageCase(root: string, name: string) {
  return packageCases(JSON.parse(await readFile(join(root, evaluationDirectory, suiteFile), 'utf8'))).get(name)
}

export async function repositoryScenario(root: string, name: string, includes: (path: string) => boolean) {
  const path = sourcePath(root, name)
  if (!includes(path)) throw new Error('Scenario is outside the product scope: ' + path)
  const target = sourcePath(await realpath(root), await realpath(join(root, path)))
  if (target !== path && !includes(target)) throw new Error('Scenario target is outside the product scope: ' + target)
  return scenario((await import(pathToFileURL(join(root, path)).href)).default)
}

export async function readSuite(root: string, path: string, paths?: readonly string[]): Promise<Suite> {
  return selectCases(suite(JSON.parse(await readFile(join(root, sourcePath(root, path)), 'utf8'))), paths)
}

export function selectCases(selected: Suite, paths?: readonly string[]): Suite {
  if (!paths) return selected
  if (!paths.length || new Set(paths).size !== paths.length || paths.some(path => !selected.cases.some(item => item.scenario === path)))
    throw new Error('Select distinct scenario paths from the declared suite')
  return {...selected, cases: selected.cases.filter(item => paths.includes(item.scenario))}
}

// Repository scenarios are trusted executable code. Planning calls no run() or
// grader, opens no runtime and supplies no provider credentials to a subject.
export async function planSuite(root: string, selected: Suite, includes?: (path: string) => boolean) {
  const {repositoryTest} = await import('../scripts/test-files.ts')
  if (!includes) {
    const files = new Set((await import('../scripts/source-files.ts')).sourceFiles(root, undefined, true))
    includes = path => files.has(path)
  }
  for (const path of selected.tests ?? []) {
    if (!repositoryTest(path) || !includes(path)) throw new Error('Expected a repository test file: ' + path)
    const file = join(root, path)
    if (!(await stat(file)).isFile()) throw new Error('Expected a test file: ' + path)
    await access(file, constants.R_OK)
  }
  const cases = []
  for (const item of selected.cases) {
    const definition = await repositoryScenario(root, item.scenario, includes)
    if (definition.modelMode === 'live') throw new Error('Controlled suites cannot include live models; use the budgeted nightly runner: ' + item.scenario)
    cases.push({...item, id: definition.id, boundary: definition.boundary, modelMode: definition.modelMode,
      timeoutMs: definition.timeoutMs, resources: definition.resources ?? [],
      graders: definition.graders.filter(grader => grader.required).map(grader => grader.id)})
  }
  return {description: selected.description, tests: selected.tests, cases,
    maximumTrialMs: cases.reduce((total, item) => total + item.timeoutMs, 0), providerCredentials: false, retries: 0}
}
