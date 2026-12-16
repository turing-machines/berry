import {writeFile, readFile, readdir} from 'node:fs/promises'
import {userInfo} from 'node:os'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {spawn} from 'node:child_process'
import {setTimeout as delay} from 'node:timers/promises'

export default scenario({
  id: 'harness-witness', version: '1', description: 'Known positive and negative witnesses for the evaluator itself.',
  boundary: 'contract', modelMode: 'none', timeoutMs: 10000, evidenceBytes: 1048576,
  async run(context) {
    const mode = context.input.mode ?? 'pass'
    await writeFile(join(context.workspace, 'owned.txt'), context.directory)
    await context.evidence.json('result', {mode, owner: await readFile(join(context.workspace, 'owned.txt'), 'utf8'),
      providerCredentialPresent: !!process.env.OPENROUTER_API_KEY,
      ...(typeof context.input.note === 'string' ? {note: context.input.note} : {}),
      // What a process of this trial can reach on the evaluating host.
      ...(typeof context.input.probe === 'string' ? {reach: {probe: await readFile(context.input.probe, 'utf8').catch(error => error.code),
        home: await readdir(userInfo().homedir).catch(() => []), processes: (await readdir('/proc').catch(() => [])).filter(name => /^\d+$/.test(name)).length}} : {})})
    context.defer('owned-resource', async () => {
      await writeFile(join(context.directory, 'cleaned'), 'yes')
      if (mode === 'cleanup-error') throw new Error('Injected cleanup failure')
    })
    context.collect('final-observation', async () => {
      if (mode === 'collect-error') throw new Error('Injected observation failure')
      await context.evidence.json('collected', {mode})
    })
    if (context.input.delayMs !== undefined) {
      const milliseconds = Number(context.input.delayMs)
      if (!Number.isSafeInteger(milliseconds) || milliseconds < 0 || milliseconds > 10000) throw new Error('Invalid witness delay')
      await delay(milliseconds, undefined, {signal: context.signal})
    }
    if (mode === 'partial') await context.evidence.gap('Injected missing observation')
    if (mode === 'exercise-error') throw new Error('Injected exercise failure')
    if (mode === 'exit') process.exit(17)
    if (mode === 'exit-child') {
      // The trial directory marks the process for a search from outside the trial's PID namespace.
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)', context.directory], {stdio: 'ignore'})
      await writeFile(join(context.directory, 'child-pid'), String(child.pid))
      process.exit(17)
    }
    if (mode === 'cancel-return') await new Promise<void>(resolve => {
      if (context.signal.aborted) resolve()
      else context.signal.addEventListener('abort', () => resolve(), {once: true})
    })
    if (mode === 'hang') await new Promise(() => {})
    console.log('Authorization: Bearer ' + (process.env.OPENROUTER_API_KEY ?? 'fixture'))
  },
  graders: [{id: 'known-outcome', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{mode: string}>('result')
    if (result.mode === 'grader-error') throw new Error('Injected grader failure')
    if (result.mode === 'invalid-reference') return {status: 'pass', explanation: 'Invalid reference witness.', evidence: ['missing']}
    return {status: result.mode === 'fail' ? 'fail' : 'pass', explanation: 'Known harness witness outcome.', evidence: ['result']}
  }}],
})
