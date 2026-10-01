import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import type {Execution} from '../../clients/shared/api.ts'
import type {Json} from '../../machine/memory/value.ts'
import {isDeepStrictEqual} from 'node:util'
import {trajectory} from '../graders/trajectory.ts'

export default scenario({
  id: 'bundle-invocation', version: '1', description: 'Invoke an exact supplied finite bundle through the owner API and compare its outcome.',
  boundary: 'api', modelMode: 'live', timeoutMs: 600000, evidenceBytes: 134_217_728,
  async run(context) {
    const {bundle, entry, input, expected, assembly = 'evals/fixtures/empty.yaml', permissions = []} = context.input
    if (typeof bundle !== 'string' || typeof entry !== 'string' || input === undefined || expected === undefined) throw new Error('Bundle scenario requires bundle text, entry, input and expected JSON values')
    if (typeof assembly !== 'string' || !Array.isArray(permissions) || permissions.some(value => typeof value !== 'string')) throw new Error('Invalid assembly or permissions')
    const driver = await MachineDriver.open(context, assembly)
    const bytes = Buffer.from(bundle)
    await context.evidence.save('subject.bundle', bytes, 'application/json')
    const root = await driver.api.admit(bytes, context.signal)
    const preparation = await driver.api.prepare(root, permissions, context.signal)
    await context.evidence.json('preparation', preparation)
    const id = await driver.invoke(preparation.root, entry, input as Json, 'subject')
    await context.evidence.json('result', {expected, view: await driver.wait(id)})
  },
  graders: [trajectory, {id: 'outcome', version: '1', required: true, async assess(evidence) {
    const {expected, view} = await evidence.json<{expected: unknown; view: Execution}>('result')
    const ok = view.outcome?.status === 'completed' && isDeepStrictEqual(view.outcome.content, expected)
    return {status: ok ? 'pass' : 'fail', explanation: 'The exact prepared export must return the expected value.', evidence: ['result', 'subject.bundle', 'preparation']}
  }}],
})
