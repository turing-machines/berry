#!/usr/bin/env node
import {packageRoot, readCLICommand, updateInstalledCLI} from './installation.ts'
import {UsageError} from './arguments.ts'
import {LocalEndpoint} from './local-endpoint.ts'
import {cliNotice, printResult, reportFailure, Progress} from './output.ts'
import {interactive} from './prompt.ts'
import {defaultTimeout, foreground, runtimeCommands} from './help.ts'

export async function runCLI(input: readonly string[]): Promise<void> {
  let progress: Progress | undefined
  const abort = new AbortController()
  const worker = process.connected && input[0] === '--serve-local'
  let serving = worker
  const interrupt = () => {process.exitCode = 130; abort.abort(new DOMException('Client interrupted', 'AbortError'))}
  const terminate = () => {if (!serving) process.exitCode = 143; abort.abort(new DOMException('Client terminated', 'AbortError'))}
  try {
    const invocation = await readCLICommand(worker ? ['runtime', 'start', '--foreground', '--json', ...input.slice(1)] : input)
    if (!invocation) return
    const {command, options} = invocation, args = [...invocation.args]
    if (command === 'session stop' && (options.has('--all') ? args.length !== 0 : args.length !== 1))
      throw new UsageError('Use berry session stop <session> or berry session stop --all')
    const id = args[0]!
    process.once('SIGINT', interrupt); process.once('SIGTERM', terminate)
    const timeout = Number(options.get('--timeout') ?? defaultTimeout)
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 2147483647) throw new UsageError('Invalid timeout in milliseconds')
    const explicit = options.has('--timeout') ? AbortSignal.any([abort.signal, AbortSignal.timeout(timeout)]) : abort.signal
    if (command === 'init') {
      const {mkdir, writeFile} = await import('node:fs/promises')
      const {basename, join, resolve} = await import('node:path')
      const dir = resolve(id ?? '.')
      await mkdir(dir, {recursive: true})
      const name = basename(dir).toLowerCase().replace(/[^a-z0-9._-]+/g, '-') || 'agent'
      await writeFile(join(dir, 'berry.json'), JSON.stringify({name, main: 'agent.md'}, null, 2) + '\n', {flag: 'wx'})
      await writeFile(join(dir, 'agent.md'), '---\nname: ' + name + '\ndescription: Berry agent\n---\nYou are a helpful assistant.\n', {flag: 'wx'})
      const result = {directory: dir, files: ['berry.json', 'agent.md']}
      console.log(options.has('--json') ? JSON.stringify(result) : 'Created ' + result.files.join(' and ') + ' in ' + result.directory)
      return
    }
    if (command === 'update') {
      const progress = new Progress(options)
      const result = await updateInstalledCLI(packageRoot, explicit, progress, interactive(options)).finally(() => progress.stop())
      console.log(options.has('--json') ? JSON.stringify(result) : 'pending' in result
        ? 'Berry build ' + result.pending.build + ' will install automatically when local work can stop safely.'
        : 'Current Berry build ' + result.installed.build + '.')
      return
    }
    if (command === 'eval compare') {
      const {compareEvaluations} = await import('./evaluation.ts')
      return await compareEvaluations(id, args[1]!, options, explicit)
    }
    if (command === 'eval') {
      const {evaluate} = await import('./evaluation.ts')
      return await evaluate(args[0] ?? '.', options, explicit, interrupt)
    }
    const [{ProjectRuntime}, {RuntimeTarget}, {chooseRuntime, describeRuntime, runtimeDirectory}] = await Promise.all([
      import('../host/project-runtime.ts'), import('./runtime-target.ts'), import('./runtime-selection.ts'),
    ])
    let project: Awaited<ReturnType<typeof ProjectRuntime.open>> | undefined
    const currentProject = async () => project ??= await ProjectRuntime.open(process.cwd())
    if (command === 'runtime use' || command === 'runtime current') {
      const project = await currentProject()
      if (command === 'runtime use') await chooseRuntime(project, id, interactive(options), explicit)
      console.log(await describeRuntime(project.destination, options.has('--json'), command === 'runtime current' ? explicit : undefined))
      return
    }
    if (command === 'shell') {
      if (process.env.WT_SESSION && !process.env.COLORTERM) process.env.COLORTERM = 'truecolor'
      const {runShell} = await import('./shell/terminal.mjs')
      return await runShell(RuntimeTarget.fromProject(await currentProject()), explicit)
    }
    const lifecycle = command === 'runtime start' || command === 'runtime stop'
    const usesRuntime = !!runtimeCommands[command] || lifecycle || command === 'deploy'
    const target = worker ? RuntimeTarget.local(options.get('--store')) : usesRuntime
      ? RuntimeTarget.fromProject(await currentProject(), options.get('--store')) : undefined
    if (lifecycle && target?.location.kind !== 'local')
      throw new UsageError('Start and stop the server on its host. To manage this computer, select berry runtime use local.')
    serving = command === 'runtime start' && foreground(options)
    const following = command === 'session open' || command === 'session events' || command === 'session manage' || command === 'run' && !options.has('--background')
    const bounded = options.has('--timeout') || !serving && !following && (usesRuntime || command === 'check' || command === 'build')
    const signal = bounded && !options.has('--timeout') ? AbortSignal.any([explicit, AbortSignal.timeout(timeout)]) : explicit
    if (command === '<routine>' || command === 'check' || command === 'build' || runtimeCommands[command] || lifecycle) {
      if (command.startsWith('runtime secret ') || command === 'runtime models')
        console.error(await describeRuntime((await currentProject()).destination))
      const {executeCLI} = await import('./runtime.ts')
      await executeCLI(invocation, signal, target, options.has('--timeout') ? signal : abort.signal)
      return
    }
    progress = new Progress(options)
    progress.start('Running ' + command + '…')
    if (command === 'runtime list') {
      const {destination} = await currentProject()
      const updates = runtimeDirectory(destination, signal)
      let step = await updates.next()
      while (!step.done) step = await updates.next()
      const directory = step.value
      progress.stop()
      printResult(command, directory.items.map(item => item.row), options)
      return
    }
    if (command === 'deploy') {
      const {packSourceClosure} = await import('./source.ts')
      const closure = await packSourceClosure(id ?? '.', signal)
      const rootPkg = closure.at(-1)!
      if (!rootPkg.manifest.name) throw new UsageError('Package berry.json must declare a "name" before deploying.')
      progress.stop()
      const {location} = target!
      const destination = location.kind === 'direct' ? location.url : 'Local'
      progress.start('Deploying to ' + destination + '…')
      const deployment = await target!.deployClosure(closure, signal)
      progress.stop()
      printResult(command, {...deployment, destination}, options)
      return
    }
  } catch (error) {
    if (serving && process.connected) {
      const {startupFailure} = await import('./local-process.ts')
      process.send?.(startupFailure(error, cliNotice(error)))
    }
    progress?.stop()
    reportFailure(error)
  }
  finally {progress?.stop(); process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', terminate)}
}
if (import.meta.main) {
  if (import.meta.filename.endsWith('.ts')) LocalEndpoint.useSourceProfile(packageRoot)
  await runCLI(process.argv.slice(2))
}
