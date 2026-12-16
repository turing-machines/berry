import {realpath} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import type {Executor, InvocationContext} from '../../runtime/control/executor.ts'
import type {Suspension} from '../../runtime/control/call/suspension.ts'
import type {Outcome} from '../../runtime/control/outcome.ts'
import {confinePath, splitTarget, type Operation, type Runner, type RunnerEnvironment} from './contract.ts'
import {executionRequest, runProtocolProcess, type ProcessCommand, type ProcessLauncher} from './protocol.ts'

const bridgeScript = fileURLToPath(new URL('./js-bridge.mjs', import.meta.url))

export type JsRunnerOptions = Readonly<{
  nodeExecutable?: string
  maxOldSpaceMb?: number
  launcher?: ProcessLauncher
}>

// Isolated ESM/TypeScript Runner:
// - Executes package JS/TS in a dedicated child process under Node's built-in
//   --permission sandbox (read-only confined to rootDir + bridge; zero fs-write,
//   zero network, zero child_process, zero worker_threads, zero native addons).
// - Strips all host secrets/tokens via systemEnvironment().
// - Speaks canonical Runner Protocol (NDJSON) for both async/await and Control
//   durable suspensions ({resume, state, wait}).
export class JsRunner implements Runner {
  readonly name = 'js'
  readonly #node: string
  readonly #maxOldSpaceMb: number
  readonly #launcher: ProcessLauncher | undefined

  constructor(options: JsRunnerOptions = {}) {
    this.#node = options.nodeExecutable ?? process.execPath
    this.#maxOldSpaceMb = options.maxOldSpaceMb ?? 256
    this.#launcher = options.launcher
  }

  async command(rootDir: string, env?: RunnerEnvironment): Promise<{rootReal: string; command: ProcessCommand}> {
    const extra = [...(env?.readRoots ?? []), ...(env?.nodeModules ? [env.nodeModules] : [])]
    const [rootReal, bridgeReal, ...extraReal] = await Promise.all([
      realpath(rootDir),
      realpath(bridgeScript),
      ...extra.map(r => realpath(r)),
    ])
    const nodeModulesReal = env?.nodeModules ? extraReal.at(-1) : undefined
    const allowRead = [...new Set([rootReal, bridgeReal, ...extraReal])].map(p => `--allow-fs-read=${p}`)
    return {
      rootReal,
      command: {
        command: this.#node,
        args: [
          '--permission',
          ...allowRead,
          `--max-old-space-size=${this.#maxOldSpaceMb}`,
          bridgeReal,
        ],
        cwd: rootReal,
        ...(nodeModulesReal && {env: {BERRY_NODE_MODULES: nodeModulesReal}}),
      },
    }
  }

  async describe(rootDir: string, file: string, exports: readonly string[], signal?: AbortSignal, env?: RunnerEnvironment): Promise<readonly Operation[]> {
    await confinePath(rootDir, file)
    const {rootReal, command} = await this.command(rootDir, env)
    return await runProtocolProcess(
      command,
      {op: 'describe', rootDir: rootReal, file, exports},
      undefined,
      signal,
      this.#launcher,
    ) as readonly Operation[]
  }

  async executor(rootDir: string, target: string, signal?: AbortSignal, env?: RunnerEnvironment): Promise<Executor> {
    signal?.throwIfAborted()
    const {file, exportName} = splitTarget(target, 'js target')
    await confinePath(rootDir, file)
    const {rootReal, command} = await this.command(rootDir, env)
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
