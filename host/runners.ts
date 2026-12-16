import {JsRunner} from '../adapters/runners/js.ts'
import {MarkdownRunner} from '../adapters/runners/md-v1.ts'
import {PythonRunner} from '../adapters/runners/python.ts'
import {defaultRunnerForFile, type Executor, type Runner, type RunnerEnvironment} from '../adapters/runners/contract.ts'

export type PackageRunnerResolver = (
  runnerName: string,
  signal?: AbortSignal,
) => Promise<Readonly<{rootDir: string; target: string; runner: Runner}> | undefined>

// Host-owned runner selection: maps file extensions to built-in runner
// adapters and resolves explicit UNIX #! package runners via PackageRegistry.
export class RunnerRegistry {
  readonly #runners = new Map<string, Runner>()
  readonly #resolvePackageRunner: PackageRunnerResolver | undefined

  static builtins(resolvePackageRunner?: PackageRunnerResolver, builtins: readonly Runner[] = [new MarkdownRunner(), new JsRunner(), new PythonRunner()]) {
    return new RunnerRegistry(builtins, resolvePackageRunner)
  }

  constructor(builtins: readonly Runner[], resolvePackageRunner?: PackageRunnerResolver) {
    for (const runner of builtins) this.#runners.set(runner.name, runner)
    this.#resolvePackageRunner = resolvePackageRunner
  }

  get(name: string): Runner | undefined {
    return this.#runners.get(name)
  }

  async resolve(targetFile: string, explicitRunner?: string, signal?: AbortSignal): Promise<Runner> {
    const name = explicitRunner ?? defaultRunnerForFile(targetFile)
    const builtin = this.#runners.get(name)
    if (builtin) return builtin
    if (this.#resolvePackageRunner) {
      const pkgRunner = await this.#resolvePackageRunner(name, signal)
      if (pkgRunner) {
        return {
          name,
          async executor(rootDir, target, sig, env?: RunnerEnvironment): Promise<Executor> {
            const merged: RunnerEnvironment = {
              ...env,
              readRoots: [...(env?.readRoots ?? []), rootDir],
            }
            const inner = await pkgRunner.runner.executor(pkgRunner.rootDir, pkgRunner.target, sig, merged)
            return {
              execute(ctx) {
                return inner.execute({...ctx, input: {rootDir, target, input: ctx.input}})
              },
            }
          },
        }
      }
    }
    throw new Error(`Unknown runner: ${name}`)
  }
}
