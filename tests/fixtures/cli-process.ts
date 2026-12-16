import type {ProcessHandle} from '../../adapters/process/contract.ts'
import {spawn} from 'node:child_process'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import assert from 'node:assert/strict'
import {readCommand} from '../../cli/arguments.ts'
import {commands, options as cliOptions} from '../../cli/help.ts'

export async function terminalLine(terminal: ProcessHandle, text: string | RegExp, signal: AbortSignal) {
  let view = await terminal.read()
  while (!view.screen!.lines.some(line => typeof text === 'string' ? line.trimEnd() === text : text.test(line))) {
    assert.equal(view.state, 'running', view.screen!.lines.join('\n'))
    view = await terminal.observe(view.cursor, 30000, signal)
  }
  return view.screen!.lines
}

export function cliInvocation(env: NodeJS.ProcessEnv, args: string[]): [string, string[]] {
  // The POSIX launcher execs the installed runtime, preserving argument bytes
  // and process ownership. On Windows the installer tests the command shim,
  // then long-lived hosts use its Node entry so signals reach the owner.
  if (env.BERRY_CLI_EXECUTABLE && process.platform !== 'win32') return [env.BERRY_CLI_EXECUTABLE, args]
  return [env.BERRY_CLI_NODE ?? process.execPath, [resolve(env.BERRY_CLI_ENTRY ?? 'cli/main.ts'), ...args]]
}

export async function selectRuntime(env: NodeJS.ProcessEnv, target: string, cwd = process.cwd()) {
  if (!env.BERRY_CONFIG_DIR) throw new Error('Runtime selection needs an isolated profile')
  const result = await runCli(['runtime', 'use', target, '--json'], env, {cwd})
  assert.equal(result.code, 0, result.errors)
}

// Pipe and terminal journeys record only the public command after a successful exit.
// Arguments may contain credentials.
export async function recordCliExit(args: readonly string[], code: number | null, env: NodeJS.ProcessEnv) {
  const coverage = env.BERRY_CLI_COVERAGE
  if (code !== 0 || !coverage || !args.length || args[0] === 'help' || args.some(arg => ['-h', '--help', '-v', '--version'].includes(arg))) return
  const {directory, subject} = JSON.parse(coverage)
  if (!isDeepStrictEqual(cliInvocation(env, []), subject)) return
  const invocation = await readCommand(args, commands, cliOptions, async () => '')
  if (invocation) await writeFile(join(directory, encodeURIComponent(invocation.command)), '')
}

// Packaging qualification uses the same journey against the installed artifact.
export async function runCli(args: string[], env: NodeJS.ProcessEnv, options: {cwd?: string; input?: string; signal?: AbortSignal; stdout?(text: string): void; stderr?(text: string): void} = {}) {
  // The caller owns the journey deadline. Standalone commands without a
  // caller signal still have a finite lifetime.
  const lifetime = options.signal ?? AbortSignal.timeout(120000)
  lifetime.throwIfAborted()
  const directory = env.BERRY_CONFIG_DIR ? undefined : await mkdtemp(join(tmpdir(), 'berry-cli-custody-'))
  const environment = {...process.env}
  // A test may only contact the runtime it explicitly supplies.
  for (const key of ['BERRY_CONFIG_DIR', 'BERRY_RUNTIME_URL', 'BERRY_SERVER_TOKEN', 'BERRY_MANAGEMENT_TOKEN', 'BERRY_RUNTIME_ID', 'BERRY_RUNTIME_CONFIG']) delete environment[key]
  Object.assign(environment, directory ? {BERRY_CONFIG_DIR: directory} : {}, env)
  const child = spawn(...cliInvocation(environment, args), {windowsHide: true, env: environment, ...options.cwd ? {cwd: options.cwd} : {},
    signal: lifetime, killSignal: 'SIGKILL', stdio: ['pipe', 'pipe', 'pipe']})
  child.stdin.end(options.input)
  let output = '', errors = ''
  child.stdout.setEncoding('utf8').on('data', chunk => {output += chunk; options.stdout?.(chunk)})
  child.stderr.setEncoding('utf8').on('data', chunk => {errors += chunk; options.stderr?.(chunk)})
  try {
    const {code, signal} = await new Promise<{code: number | null; signal: NodeJS.Signals | null}>((resolve, reject) => {
      let failure: Error | undefined
      child.once('error', error => {failure = error})
      child.once('close', (code, signal) => failure ? reject(failure) : resolve({code, signal}))
    })
    assert.equal(signal, null, `CLI ${args[0]} terminated with ${signal}\n${errors}${output}`)
    await recordCliExit(args, code, environment)
    return {code, output, errors}
  } finally {if (directory) await rm(directory, {recursive: true, force: true})}
}
