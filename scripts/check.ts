import {spawnSync} from 'node:child_process'
import {mkdirSync, writeFileSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {cachedBuild, fingerprint, buildEnvironment} from './build-cache.ts'
import {selectTests} from './test-selection.ts'
import {guardWorkload} from './workload.ts'
import {projectFingerprint, typecheckCommand} from './check-inputs.ts'
import {desktopSources} from '../clients/desktop/sources.ts'
import {architectureConfigurations, architectureSources} from './architecture-sources.ts'

const root = process.cwd(), args = process.argv.slice(2)
const plan = args[0] === '--plan'
if (plan) args.shift()
const tests = args.length === 1 && args[0] === '--static' ? [] : selectTests(root, args)
console.log(JSON.stringify({check: 'selection', tests, desktop: false, staticChecks: ['types', 'client-types', 'architecture']}))
if (plan) process.exit(0)
await guardWorkload()
const npm = process.env.npm_execpath
if (!npm) throw new Error('Use npm run check -- <test files> | --suite <suite.json> | --static | --all')
const run = (args: string[]) => {
  const result = spawnSync(process.execPath, args, {stdio: 'inherit', timeout: 3600000})
  if (result.error || result.status !== 0) throw result.error ?? new Error('Check failed: ' + args.join(' '))
}
// Enter the existing guarded owners once. Nested npm processes add startup
// work even when their verified outputs are already current.
const preparationTimeout = setTimeout(() => {
  process.stderr.write('Check preparation exceeded its one-hour deadline\n')
  process.exit(124)
}, 3600000)
try {
  await import('./acp-bridges.ts')
  await import(new URL('../clients/ui-kit/build.mjs', import.meta.url).href)
} finally {clearTimeout(preparationTimeout)}

// These are compiler/architecture results, not cached test outcomes. Compiler
// projects own their complete source and type dependency closures. Architecture
// owns its source inventory independently of the tests and evaluator programs.
// A source or compiler change invalidates its check; an unchanged check keeps
// its exact successful log. Behavioral tests always execute when selected.
const toolchain = ['package.json', 'package-lock.json', 'tsconfig.json', 'scripts/check.ts', 'scripts/check-inputs.ts',
  'node_modules/.package-lock.json', ...['clients/app', 'clients/ui-kit', 'clients/desktop', 'components/acp/bridges']
    .flatMap(path => [path + '/package.json', path + '/package-lock.json', path + '/node_modules/.package-lock.json']),
  'vendor/berry-cloud-client-0.1.0.tgz']
for (const step of [
  {name: 'types', configurations: ['tsconfig.json'], inputs: [], files: undefined,
    command: typecheckCommand('tsconfig.json', '.build-cache/checks/types.tsbuildinfo')},
  {name: 'client-types', configurations: ['clients/app/tsconfig.json'], inputs: [], files: undefined,
    command: typecheckCommand('clients/app/tsconfig.json', '.build-cache/checks/client-types.tsbuildinfo')},
  {name: 'architecture', configurations: architectureConfigurations, files: () => architectureSources(root).files,
    inputs: ['scripts/arch-check.ts', 'scripts/architecture-sources.ts', 'clients/app/assets', ...Object.values(desktopSources)],
    command: ['scripts/arch-check.ts']},
]) {
  const output = '.build-cache/checks/' + step.name + '.log'
  await cachedBuild({name: 'check-' + step.name,
    inputs: () => projectFingerprint(root, step.configurations, step.files?.()) + fingerprint(root, [...toolchain, ...step.inputs]) + buildEnvironment(),
    outputs: () => step.name === 'architecture' ? [output] : [output, '.build-cache/checks/' + step.name + '.tsbuildinfo'],
    build() {
      const result = spawnSync(process.execPath, step.command, {encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: 600000})
      process.stdout.write(result.stdout ?? ''); process.stderr.write(result.stderr ?? '')
      if (result.error || result.status !== 0) throw result.error ?? new Error(step.name + ' failed')
      mkdirSync(resolve(root, '.build-cache/checks'), {recursive: true})
      writeFileSync(join(root, output), (result.stdout ?? '') + (result.stderr ?? ''))
    }})
}
if (tests.length) run([npm, 'test', '--', ...tests])
