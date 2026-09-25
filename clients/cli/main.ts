import { compose } from '../../composition/compose.ts'
import { loadAssembly, checkAssembly } from '../../composition/assembly.ts'
import { components } from '../../composition/components.ts'
import { fileURLToPath } from 'node:url'

const raw = process.argv.slice(2)
let installed: Awaited<ReturnType<typeof components>> | undefined
try {
  function option(name: string): string | undefined {
    const index = raw.indexOf(name)
    if (index < 0) return undefined
    const value = raw[index + 1]
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${name}`)
    raw.splice(index, 2)
    if (raw.includes(name)) throw new Error(`Duplicate option: ${name}`)
    return value
  }
  const assemblyPath = option('--assembly')
  const workspace = option('--workspace')
  if (raw.some(value => value.startsWith('--'))) throw new Error('Unknown CLI option')
  const [command, path, ...args] = raw
  if (!path || !['run', 'inspect', 'resume', 'cancel'].includes(command ?? '')) {
    throw new Error('Usage: npm run cli -- run <file> [text] | inspect <file> | resume <file> <execution-id> | cancel <file> <execution-id> [--assembly <yaml-path>] [--workspace <directory>]')
  }
  if (command !== 'run' && args.length !== (command === 'inspect' ? 0 : 1)) throw new Error('Unexpected or missing command argument')
  if ((assemblyPath || workspace) && ['inspect', 'cancel'].includes(command!)) throw new Error('Inspection and cancellation use history without an assembly or workspace')
  if (['run', 'resume'].includes(command!)) installed = await components(workspace ? { workspace, state: path,
    environment: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8' } } : undefined)
  const assembly = ['run', 'resume'].includes(command!) ? loadAssembly(assemblyPath
    ?? fileURLToPath(new URL('../../assemblies/text.yaml', import.meta.url)), installed!.bindings, {
    ...(process.env.ANTHROPIC_API_KEY ? { anthropic: process.env.ANTHROPIC_API_KEY } : {}),
    ...(process.env.OPENROUTER_API_KEY ? { openrouter: process.env.OPENROUTER_API_KEY } : {}),
  }, fetch) : undefined
  const machine = compose(path, assembly?.bindings ?? [], assembly?.limits.concurrency ?? 1)
  const abort = new AbortController()
  const interrupt = () => abort.abort()
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', interrupt)
  try {
    if (assembly) checkAssembly(machine, assembly)
    if (command === 'inspect') console.log(JSON.stringify({ machineId: machine.id, executions: machine.executions }, null, 2))
    else if (command === 'cancel') {
      if (!args[0]) throw new Error('Missing execution ID')
      machine.cancel(args[0])
      console.log(JSON.stringify(machine.inspect(args[0]), null, 2))
    } else {
      const { entry, limits } = assembly!
      const { timeout, ...allowance } = limits
      const id = command === 'run' ? machine.start(entry.target, args.length ? args.join(' ') : undefined, entry.permissions,
        { ...allowance, deadline: Date.now() + timeout }) : args[0]
      if (!id) throw new Error('Missing execution ID')
      const outcome = await machine.run(id, abort.signal)
      console.log(JSON.stringify({ machineId: machine.id, executionId: id, outcome }, null, 2))
      if (outcome.status !== 'completed') process.exitCode = 1
    }
  } finally {
    process.removeListener('SIGINT', interrupt)
    process.removeListener('SIGTERM', interrupt)
    machine.close()
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Machine failed')
  process.exitCode = 1
} finally {
  try { await installed?.close() }
  catch (error) {
    console.error(error instanceof Error ? error.message : 'Component cleanup failed')
    process.exitCode = 1
  }
}
