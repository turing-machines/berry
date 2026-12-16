import {ProcessDriver} from '../drivers/process.ts'
import {scenario} from '../scenario.ts'
import type {ProcessResult} from '../drivers/process.ts'

export default scenario({
  id: 'process-witness', version: '1', description: 'External clients use the common owner and evidence lifecycle.',
  boundary: 'contract', modelMode: 'none', timeoutMs: 10000, evidenceBytes: 1048576,
  async run(context) {
    const process = await ProcessDriver.start(context, 'client', globalThis.process.execPath,
      ['-e', "process.stdout.write('READY'); process.stderr.write('diagnostic'); process.exit(Number(process.argv[1]))", String(context.input.code ?? 0)])
    if (context.input.mode === 'error') process.child.emit('error', new AggregateError([
      new Error('Process observation failed', {cause: Object.assign(new Error('Original resource refused'), {code: 'EIO'})}),
    ], 'Client process failed'))
    await process.wait(context.signal)
  },
  graders: [{id: 'client-result', version: '1', required: true, async assess(evidence) {
    const exit = await evidence.json<ProcessResult>('client/exit')
    const stdout = await evidence.text('client/stdout')
    return {status: exit.error ? 'error' : exit.code === 0 && stdout === 'READY' ? 'pass' : 'fail',
      explanation: 'The client must exit successfully and emit its result.', evidence: ['client/exit', 'client/stdout']}
  }}],
})
