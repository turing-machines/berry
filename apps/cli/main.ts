import { compose } from '../../composition/compose.ts'
import { models } from '../../composition/models.ts'
import { loadRoutines } from '../../composition/load.ts'
import { readFileSync } from 'node:fs'

const raw = process.argv.slice(2)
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
  const routinePath = option('--routines')
  const entryName = option('--entry')
  const catalogPath = option('--catalog')
  if ((catalogPath || entryName) && !routinePath) throw new Error('--catalog and --entry require --routines')
  if (raw.some(value => value.startsWith('--'))) throw new Error('Unknown CLI option')
  const [command, path, ...args] = raw
  if (!path || !['run', 'inspect', 'resume', 'cancel'].includes(command ?? '')) {
    throw new Error('Usage: npm start -- run <file> [text] | inspect <file> | resume <file> <execution-id> | cancel <file> <execution-id> [--routines <file-or-directory>] [--entry <name>] [--catalog <yaml-path>]')
  }
  const catalog = routinePath ? models(readFileSync(catalogPath ?? new URL('../../assemblies/models.yaml', import.meta.url), 'utf8'), {
    ...(process.env.ANTHROPIC_API_KEY ? { anthropic: process.env.ANTHROPIC_API_KEY } : {}),
    ...(process.env.OPENROUTER_API_KEY ? { openrouter: process.env.OPENROUTER_API_KEY } : {}),
  }, fetch) : undefined
  const sources = routinePath ? loadRoutines(routinePath) : undefined
  const native = sources !== undefined && catalog ? { sources, catalog, ...(entryName === undefined ? {} : { entry: entryName }) } : undefined
  const { machine, entry } = compose(path, native)
  const abort = new AbortController()
  const interrupt = () => abort.abort()
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', interrupt)
  try {
    if (command === 'inspect') console.log(JSON.stringify({ machineId: machine.id, executions: machine.executions }, null, 2))
    else if (command === 'cancel') {
      if (!args[0]) throw new Error('Missing execution ID')
      machine.cancel(args[0])
      console.log(JSON.stringify(machine.inspect(args[0]), null, 2))
    } else {
      const id = command === 'run' ? machine.start(entry.target, args.length ? args.join(' ') : undefined, entry.permissions, {
        calls: 8, steps: 16, concurrency: 4, deadline: Date.now() + 60_000,
      }) : args[0]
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
}
