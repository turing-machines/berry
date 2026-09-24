import { compose } from '../../composition/compose.ts'

const [command, path, ...args] = process.argv.slice(2)
try {
  if (!path || !['run', 'inspect', 'resume', 'cancel'].includes(command ?? '')) {
    throw new Error('Usage: npm start -- run <file> <text> | inspect <file> | resume <file> <execution-id> | cancel <file> <execution-id>')
  }
  const machine = compose(path)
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
      const id = command === 'run' ? machine.start('text-report', args.join(' '), ['word-count'], {
        calls: 8, steps: 16, concurrency: 4, deadline: Date.now() + 30_000,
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
