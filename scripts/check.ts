import {execFile, spawn} from 'node:child_process'
import {existsSync, mkdirSync, writeFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {promisify} from 'node:util'
import {each} from '../adapters/distribution/concurrency.ts'
import {cachedBuild} from './build-cache.ts'
import {fingerprint} from './file-fingerprint.ts'
import {changedChecks, selectTests} from './test-selection.ts'
import {guardWorkload, workloadWorkers} from './workload.ts'
import {projectFingerprint, typecheckCommand} from './check-inputs.ts'
import {authoredManifests, architectureConfigurations, architectureRoots, architectureSources, standaloneProject} from './architecture-sources.ts'
import {dependencyProjects} from './dependencies.ts'

const root = process.cwd(), args = process.argv.slice(2)
const plan = args[0] === '--plan'
if (plan) args.shift()
const selection = args.length === 1 && args[0] === '--changed' ? await changedChecks(root) : undefined
const tests = selection?.tests ?? (args.length === 1 && args[0] === '--static' ? [] : await selectTests(root, args))
const staticChecks = selection?.staticChecks === false ? [] : ['types', ...(tests.length ? ['test-types'] : []), 'architecture']
console.log(JSON.stringify({check: 'selection', tests, staticChecks}))
if (plan || !staticChecks.length && !tests.length) process.exit(0)
await guardWorkload()
const npm = process.env.npm_execpath
if (!npm) throw new Error('Use npm run check -- <test files> | --suite <suite.json> | --static | --all')
// Every independent check runs and the run ends with all of their failures:
// stopping at the first one hid the next until another whole run.
const failed: string[] = []
const run = async (args: string[]) => {
  const child = spawn(process.execPath, args, {windowsHide: true, stdio: 'inherit'})
  const stop = (signal: NodeJS.Signals) => {if (child.exitCode === null && child.signalCode === null) child.kill(signal)}
  process.once('SIGINT', stop); process.once('SIGTERM', stop)
  const timer = setTimeout(() => stop('SIGKILL'), 3600000)
  const outcome = await new Promise<{code: number | null; signal: NodeJS.Signals | null; error?: Error}>(resolveRun => {
    child.once('error', error => resolveRun({code: null, signal: null, error}))
    child.once('close', (code, signal) => resolveRun({code, signal}))
  })
  clearTimeout(timer); process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop)
  if (outcome.error || outcome.signal || outcome.code !== 0) failed.push('tests')
}
// Enter the existing guarded owners once. Nested npm processes add startup
// work even when their verified outputs are already current.
const preparationTimeout = setTimeout(() => {
  process.stderr.write('Check preparation exceeded its one-hour deadline\n')
  process.exit(124)
}, 3600000)
try {
  await (await import('./acp-bridges.ts')).buildBridges()
  if (existsSync(join(root, 'berry-ui/renderers/build.mjs'))) await import(new URL('../berry-ui/renderers/build.mjs', import.meta.url).href)
} finally {clearTimeout(preparationTimeout)}

// These are compiler/architecture results, not cached test outcomes. Compiler
// projects own their complete source and type dependency closures. Architecture
// owns its source inventory independently of the tests and evaluator programs.
// A source or compiler change invalidates its check; an unchanged check keeps
// its exact successful log. Behavioral tests always execute when selected.
if (tests.length) {
  mkdirSync(join(root, '.build-cache/checks'), {recursive: true})
  // Selected tests still compile against the same ambient vendor types as their source modules.
  writeFileSync(join(root, '.build-cache/checks/tests.json'), JSON.stringify({extends: '../../tsconfig.json',
    include: architectureRoots.map(area => `../../${area}/**/*.d.ts`), files: tests.map(path => '../../' + path)}))
}
const execute = promisify(execFile)
const toolchain = ['tsconfig.json', 'scripts/check.ts', 'scripts/check-inputs.ts', 'scripts/dependencies.ts',
  ...dependencyProjects.flatMap(path => ['package.json', 'package-lock.json', 'node_modules/.package-lock.json'].map(name => join(path, name)))]
const steps = [
  {name: 'types', configurations: ['tsconfig.json'], inputs: [], files: undefined,
    command: typecheckCommand('tsconfig.json', '.build-cache/checks/types.tsbuildinfo')},
  ...(tests.length ? [{name: 'test-types', configurations: ['.build-cache/checks/tests.json'], inputs: [], files: undefined,
    command: typecheckCommand('.build-cache/checks/tests.json', '.build-cache/checks/test-types.tsbuildinfo')}] : []),
  {name: 'architecture', configurations: architectureConfigurations, files: () => architectureSources(root).files,
    inputs: ['scripts/arch-check.ts', 'scripts/architecture-sources.ts', ...authoredManifests(root), 'scripts/source-files.ts', 'berry-ui/shared/assets'],
    command: ['scripts/arch-check.ts']},
]
// Typecheck projects, architecture checks and selected tests have disjoint
// outputs and cache leases. Overlap them to minimize critical-path wall time.
const staticRun = staticChecks.length ? each(steps, workloadWorkers(), undefined, async step => {
  const output = '.build-cache/checks/' + step.name + '.log'
  try {await cachedBuild({name: 'check-' + step.name,
    inputs: digest => projectFingerprint(root, step.configurations, step.files?.(), digest)
      + (step.name === 'architecture' ? projectFingerprint(root, [standaloneProject], undefined, digest) : '')
      + fingerprint(root, [...toolchain, ...step.inputs], undefined, digest),
    outputs: () => step.name === 'architecture' ? [output] : [output, '.build-cache/checks/' + step.name + '.tsbuildinfo'],
    async build() {
      try {
        const {stdout, stderr} = await execute(process.execPath, step.command, {windowsHide: true, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 600000})
        process.stdout.write(stdout ?? ''); process.stderr.write(stderr ?? '')
        mkdirSync(resolve(root, '.build-cache/checks'), {recursive: true})
        writeFileSync(join(root, output), (stdout ?? '') + (stderr ?? ''))
      } catch (error) {
        const failedRun = error as {stdout?: string; stderr?: string}
        if (failedRun.stdout) process.stdout.write(failedRun.stdout)
        if (failedRun.stderr) process.stderr.write(failedRun.stderr)
        throw new Error(step.name + ' failed', {cause: error})
      }
    }})} catch (error) {failed.push(step.name); process.stderr.write((error instanceof Error ? error.message : String(error)) + '\n')}
}) : Promise.resolve()
const testRun = tests.length ? run([npm, 'test', '--', ...tests]) : Promise.resolve()
await Promise.all([staticRun, testRun])
if (failed.length) {
  process.stderr.write('Check failed: ' + failed.join(', ') + '\n')
  process.exit(1)
}
