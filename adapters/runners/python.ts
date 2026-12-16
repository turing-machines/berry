import {realpath} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import type {Executor, InvocationContext} from '../../runtime/control/executor.ts'
import type {Suspension} from '../../runtime/control/call/suspension.ts'
import type {Outcome} from '../../runtime/control/outcome.ts'
import {executable} from '../process/executable.ts'
import {confinePath, splitTarget, type Operation, type Runner, type RunnerEnvironment} from './contract.ts'
import {executionRequest, runProtocolProcess, type ProcessLauncher} from './protocol.ts'

const bridgeScript = fileURLToPath(new URL('./python-bridge.py', import.meta.url))

export function pythonExecutable(): string {
  const name = process.platform === 'win32' ? 'python' : 'python3'
  const path = executable(name)
  if (!path) throw new Error('Python code requires ' + name + ' on PATH')
  return path
}

export type PythonRunnerOptions = Readonly<{
  python?: string
  launcher?: ProcessLauncher
}>

export class PythonRunner implements Runner {
  readonly name = 'python'
  #python: string | undefined
  readonly #launcher: ProcessLauncher | undefined

  constructor(options: PythonRunnerOptions = {}) {
    this.#python = options.python ?? (process.env.BERRY_PYTHON || undefined)
    this.#launcher = options.launcher
  }

  command(rootDir: string, env?: RunnerEnvironment) {
    return {command: env?.python ?? (this.#python ??= pythonExecutable()), args: ['-I', bridgeScript], cwd: rootDir}
  }

  async describe(rootDir: string, file: string, exports: readonly string[], signal?: AbortSignal, env?: RunnerEnvironment): Promise<readonly Operation[]> {
    await confinePath(rootDir, file)
    const rootReal = await realpath(rootDir)
    return await runProtocolProcess(
      this.command(rootReal, env),
      {op: 'describe', rootDir: rootReal, file, exports},
      undefined,
      signal,
      this.#launcher,
    ) as readonly Operation[]
  }

  async executor(rootDir: string, target: string, signal?: AbortSignal, env?: RunnerEnvironment): Promise<Executor> {
    signal?.throwIfAborted()
    const {file, exportName} = splitTarget(target, 'python target')
    await confinePath(rootDir, file)
    const rootReal = await realpath(rootDir)
    const command = this.command(rootReal, env)
    const launcher = this.#launcher
    return {
      execute(ctx: InvocationContext): Promise<Outcome | Suspension> {
        return runProtocolProcess(
          command,
          executionRequest(rootReal, file, exportName, ctx),
          ctx,
          ctx.signal,
          launcher,
        ) as Promise<Outcome | Suspension>
      },
    }
  }
}
