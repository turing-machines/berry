import {spawn, spawnSync} from 'node:child_process'
import {mkdir, open} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import type {Readable, Writable} from 'node:stream'
import {once} from 'node:events'
import {each} from '../adapters/distribution/concurrency.ts'
import {writeJson} from '../evals/evidence.ts'
import {Logger} from '../utils/log.ts'
import {prepareNodeReports} from '../adapters/log/node.ts'

// Start checks (and their deadlines) only when admitted. Nested suites share
// the same worker allowance. each joins siblings before fixture cleanup.
export async function joinChecks<const T extends readonly unknown[]>(workers: number,
  checks: {[K in keyof T]: (workers: number) => Promise<T[K]>}): Promise<T> {
  const width = Math.min(workers, checks.length)
  const results: unknown[] = []
  await each(checks.entries(), width, undefined, async ([index, start]) => {
    results[index] = await start(Math.floor(workers / width))
  })
  return results as unknown as T
}

// The invocation, not individual temporary fixtures, owns retained diagnostics.
// A bounded transcript keeps draining after its cap; logs cannot kill a test.
export async function runTests(args: string[], environment: NodeJS.ProcessEnv, output: {stdout: Writable; stderr: Writable} = {stdout: process.stdout, stderr: process.stderr}) {
  const mode = environment.BERRY_TEST_OUTPUT ?? 'compact'
  if (!['compact', 'tap'].includes(mode)) throw new Error('BERRY_TEST_OUTPUT must be compact or tap')
  if (args.some(arg => arg.startsWith('--test-reporter'))) throw new Error('runTests owns reporters; use BERRY_TEST_OUTPUT=tap for full console output')
  const level = environment.BERRY_LOG ?? 'debug'
  new Logger({sink: {write() {}}, level, timestamp: () => '', monotonic: () => 0})
  const directory = join(resolve(environment.BERRY_TEST_LOG_ROOT ?? join(environment.BERRY_CI_EVIDENCE ?? tmpdir(), 'berry-tests')), new Date().toISOString().replaceAll(':', '-') + '-' + randomUUID())
  await mkdir(directory, {recursive: true, mode: 0o700})
  // Reporters are ESM specifiers: a raw Windows UNC path is parsed as a package.
  const command = [...prepareNodeReports(join(directory, 'reports')),
    '--test-reporter=' + new URL('./test-reporter.ts?format=tap', import.meta.url).href, '--test-reporter-destination=stdout',
    ...(mode === 'compact' ? ['--test-reporter=' + new URL('./test-reporter.ts', import.meta.url).href, '--test-reporter-destination=stderr'] : []), ...args]
  const revision = spawnSync('git', ['rev-parse', 'HEAD'], {windowsHide: true, encoding: 'utf8'}), workingStatus = spawnSync('git', ['status', '--porcelain'], {windowsHide: true, encoding: 'utf8'})
  const report = {started: new Date().toISOString(), cwd: process.cwd(), node: process.version, args: command, level,
    source: {commit: revision.status === 0 ? revision.stdout.trim() : null, dirty: workingStatus.status === 0 ? !!workingStatus.stdout : null}}
  await writeJson(join(directory, 'run.json'), {...report, status: 'running'})
  output.stderr.write('Test diagnostics: ' + directory + '\n')
  const childEnvironment: NodeJS.ProcessEnv = {...environment, BERRY_LOG: level, BERRY_TEST_LOG_DIRECTORY: directory}
  delete childEnvironment.NODE_TEST_CONTEXT
  const child = spawn(process.execPath, command, {windowsHide: true, stdio: ['inherit', 'pipe', 'pipe'], env: childEnvironment})
  let error: string | undefined
  child.once('error', value => {error = value.message})
  const exit = new Promise<{code: number | null; signal: string | null}>(resolve => child.once('close', (code, signal) => resolve({code, signal})))
  const copy = async (source: Readable, name: string, target?: Writable, consoleLimit = Infinity) => {
    const file = await open(join(directory, name), 'wx', 0o600)
    let received = 0, retained = 0, displayed = 0, failure: string | undefined
    try {
      for await (const chunk of source) {
        const bytes = Buffer.from(chunk)
        received += bytes.length
        if (target && displayed < consoleLimit) {
          const preview = bytes.subarray(0, consoleLimit - displayed)
          if (!target.write(preview)) await once(target, 'drain')
          displayed += preview.length
        }
        if (failure || retained >= 32 * 1024 * 1024) continue
        const part = bytes.subarray(0, 32 * 1024 * 1024 - retained)
        try {await file.writeFile(part); retained += part.length}
        catch (error) {failure = String(error)}
      }
    } finally {await file.close()}
    return {received, retained, displayed, complete: !failure && retained === received, ...(failure ? {error: failure} : {})}
  }
  const [result, stdout, stderr] = await Promise.all([exit, copy(child.stdout!, 'tests.tap', mode === 'tap' ? output.stdout : undefined),
    copy(child.stderr!, 'stderr.log', output.stderr, mode === 'compact' ? 32 * 1024 : Infinity)])
  const status = !error && result.code === 0 && !result.signal ? 'pass' : 'fail'
  const console = {mode, stdoutBytes: stdout.displayed, stderrBytes: stderr.displayed, truncated: stderr.displayed < stderr.received}
  if (console.truncated) output.stderr.write('Test preview truncated; retained diagnostics: ' + directory + '\n')
  output.stderr.write('Test result: ' + status.toUpperCase() + '; exit=' + result.code + '; signal=' + result.signal
    + '; TAP' + (stdout.complete ? '' : ' (incomplete)') + ': ' + join(directory, 'tests.tap') + '\n')
  await writeJson(join(directory, 'run.json'), {...report, finished: new Date().toISOString(),
    status, ...result, ...(error ? {error} : {}), stdout, stderr, console})
  return {directory, ...result}
}
