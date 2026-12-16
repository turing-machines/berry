import {spawn, spawnSync} from 'node:child_process'
import {sourceFiles} from './source-files.ts'
import {createWriteStream, readFileSync} from 'node:fs'
import {mkdir, readFile, rm, writeFile} from 'node:fs/promises'
import {release} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {parseArgs} from 'node:util'
import {cachedBuild, hash, sourceOnly} from './build-cache.ts'
import {fingerprint} from './file-fingerprint.ts'
import {guardWorkload} from './workload.ts'
import {sourceDependencies} from './test-selection.ts'

// Build objects already own atomic publication, integrity, restoration and
// eviction. A successful CI check is another immutable artifact in that store.
// External publication/activation is reconciled by its owner, never cached here.
export type CIStage = Readonly<{name: string; command: readonly string[]; root?: string
  sources?: readonly string[]; inputs?: readonly string[]; outputs?: readonly string[]; environment?: Readonly<Record<string, string>>
  minutes: number}>

export function ciSourceFiles(root: string): string[] {
  return sourceFiles(root)
    .filter(path => !path.startsWith('.gitea/') && !sourceOnly(path))
}

export async function ciStage(stage: CIStage) {
  if (!/^[a-z0-9-]+$/.test(stage.name) || !stage.command.length || !(stage.minutes > 0)) throw new Error('Invalid CI stage')
  const started = Date.now(), root = resolve(stage.root ?? process.cwd()), evidence = 'ci-evidence/' + stage.name
  const directory = resolve(root, evidence), log = join(directory, 'output.log')
  const command = stage.command.map(value => value.replaceAll('{evidence}', evidence))
  const environment = {...process.env, ...stage.environment, BERRY_CI_EVIDENCE: directory}
  const run = async () => {
    await rm(directory, {recursive: true, force: true})
    await mkdir(directory, {recursive: true, mode: 0o700})
    const file = createWriteStream(log, {mode: 0o600}), started = Date.now()
    const launch = process.platform === 'win32' && command[0] === 'npm'
      ? [process.execPath, join(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), ...command.slice(1)] : command
    const child = spawn(launch[0]!, launch.slice(1), {cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: process.platform !== 'win32'})
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk: Buffer) => {process.stdout.write(chunk); file.write(chunk)})
    let interrupted = false
    const stop = () => {
      interrupted = true
      if (!child.pid) return
      if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], {windowsHide: true, stdio: 'ignore', timeout: 10000})
      else try {process.kill(-child.pid, 'SIGKILL')} catch (error) {if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error}
    }
    process.once('SIGINT', stop); process.once('SIGTERM', stop)
    const timer = setTimeout(stop, stage.minutes * 60_000)
    let error: string | undefined
    child.once('error', failure => {error = failure.message})
    const outcome = await new Promise<{code: number | null; signal: string | null}>(done => child.once('close', (code, signal) => done({code, signal})))
    clearTimeout(timer); process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop)
    await new Promise<void>(done => file.end(done))
    const result = {source: process.env.GITHUB_SHA, run: process.env.GITHUB_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT,
      started: new Date(started).toISOString(), ms: Date.now() - started, ...outcome, interrupted, error}
    await writeFile(join(directory, 'result.json'), JSON.stringify(result) + '\n', {mode: 0o600})
    if (error || interrupted || outcome.code !== 0 || outcome.signal) throw new Error('CI stage ' + stage.name + ' failed: ' + (error ?? outcome.signal ?? outcome.code) + '; ' + log)
  }
  let cached: Awaited<ReturnType<typeof cachedBuild>> | undefined
  // Local selected checks still execute. Only trusted CI with its persistent
  // cache may consume successful qualification evidence from another attempt.
  if (process.env.CI === 'true' && process.env.GITEA_ACTIONS === 'true' && process.env.BERRY_CI_CACHE_ROOT) {
    const tests = stage.command.includes('--test') ? stage.command.filter(value => value.endsWith('.test.ts')) : []
    const sources = stage.sources ?? (tests.length ? tests : undefined)
    const paths = sources ? [...await sourceDependencies(root, sources), ...stage.inputs ?? []] : stage.inputs ?? ciSourceFiles(root)
    cached = await cachedBuild({name: 'ci-' + stage.name, root,
      inputs: digest => hash(JSON.stringify([fingerprint(root, paths, undefined, digest), stage.command, stage.outputs ?? [], stage.environment ?? {},
        stage.minutes, release(), process.env.GITHUB_REPOSITORY, hash(readFileSync(new URL(import.meta.url)))])),
      outputs: () => [evidence, ...stage.outputs ?? []], build: run})
  } else await run()
  const result = JSON.parse(await readFile(join(directory, 'result.json'), 'utf8')) as {source?: string; run?: string; attempt?: string; ms: number}
  const receipt = {stage: stage.name, reused: cached?.reused ?? false, ms: Date.now() - started, ...cached ? {input: cached.input, output: cached.output} : {},
    evidence, original: result}
  console.log(JSON.stringify({event: 'ci.stage', ...receipt}))
  return receipt
}

if (import.meta.main) {
  const args = process.argv.slice(2), separator = args.indexOf('--')
  if (separator < 0) throw new Error('Usage: ci-stage.ts NAME [--source PATH] [--input PATH] [--exact-inputs] [--output PATH] [--env NAME] [--minutes N] -- COMMAND [ARG...]')
  const {positionals, values} = parseArgs({args: args.slice(0, separator), allowPositionals: true,
    options: {source: {type: 'string', multiple: true}, input: {type: 'string', multiple: true}, 'exact-inputs': {type: 'boolean', default: false}, output: {type: 'string', multiple: true}, env: {type: 'string', multiple: true}, minutes: {type: 'string', default: '60'}}})
  if (positionals.length !== 1) throw new Error('Select one CI stage name')
  if (values['exact-inputs'] && !values.input?.length && !values.source?.length) throw new Error('--exact-inputs requires at least one --input or --source')
  const command = args.slice(separator + 1)
  const scoped = values['exact-inputs'] || Boolean(values.source) || command.includes('--test') && command.some(value => value.endsWith('.test.ts'))
  await guardWorkload()
  await ciStage({name: positionals[0]!, command, minutes: Number(values.minutes),
    ...values.source ? {sources: values.source} : {},
    ...values.input ? {inputs: [...scoped ? [] : ciSourceFiles(process.cwd()), ...values.input]} : {},
    ...values.output ? {outputs: values.output} : {},
    environment: Object.fromEntries((values.env ?? []).flatMap(name => process.env[name] === undefined ? [] : [[name, process.env[name]!]]))})
}
