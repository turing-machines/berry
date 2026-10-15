import {spawn, spawnSync} from 'node:child_process'
import {mkdir, open} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import type {Readable, Writable} from 'node:stream'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {writeJson} from '../evals/evidence.ts'
import {Logger} from '../utils/log.ts'
import {beginTiming, timingContext} from '../evals/timing.ts'

// The invocation, not individual temporary fixtures, owns retained diagnostics.
// A bounded transcript keeps draining after its cap; logs cannot kill a test.
export async function runTests(args: string[], environment: NodeJS.ProcessEnv, output: {stdout: Writable; stderr: Writable} = {stdout: process.stdout, stderr: process.stderr}) {
  const timing = beginTiming('test', 'node-tests', environment)
  try {
    const result = await runTestProcess(args, {...environment, BERRY_DEVELOPMENT_PARENT_ID: timing.id}, output)
    timing.finish(result.code === 0 && !result.signal ? 'pass' : 'error')
    return result
  } finally {timing.finish('error')}
}

async function runTestProcess(args: string[], environment: NodeJS.ProcessEnv, output: {stdout: Writable; stderr: Writable}) {
  const mode = environment.BERRY_TEST_OUTPUT ?? 'compact'
  if (!['compact', 'tap'].includes(mode)) throw new Error('BERRY_TEST_OUTPUT must be compact or tap')
  if (args.some(arg => arg.startsWith('--test-reporter'))) throw new Error('runTests owns reporters; use BERRY_TEST_OUTPUT=tap for full console output')
  const command = ['--test-reporter=tap', '--test-reporter-destination=stdout',
    ...(mode === 'compact' ? ['--test-reporter=' + fileURLToPath(new URL('./test-reporter.ts', import.meta.url)), '--test-reporter-destination=stderr'] : []), ...args]
  const level = environment.BERRY_LOG ?? 'debug'
  new Logger({sink: {write() {}}, level, timestamp: () => '', monotonic: () => 0})
  const directory = join(resolve(environment.BERRY_TEST_LOG_ROOT ?? join(tmpdir(), 'berry-tests')), new Date().toISOString().replaceAll(':', '-') + '-' + randomUUID())
  await mkdir(directory, {recursive: true, mode: 0o700})
  const revision = spawnSync('git', ['rev-parse', 'HEAD'], {encoding: 'utf8'}), workingStatus = spawnSync('git', ['status', '--porcelain'], {encoding: 'utf8'})
  const report = {started: new Date().toISOString(), cwd: process.cwd(), node: process.version, args: command, level, timing: timingContext(environment),
    source: {commit: revision.status === 0 ? revision.stdout.trim() : null, dirty: workingStatus.status === 0 ? !!workingStatus.stdout : null}}
  await writeJson(join(directory, 'run.json'), {...report, status: 'running'})
  output.stderr.write('Test diagnostics: ' + directory + '\n')
  const childEnvironment: NodeJS.ProcessEnv = {...environment, BERRY_LOG: level, BERRY_TEST_LOG_DIRECTORY: directory}
  delete childEnvironment.NODE_TEST_CONTEXT
  const child = spawn(process.execPath, command, {stdio: ['inherit', 'pipe', 'pipe'], env: childEnvironment})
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
