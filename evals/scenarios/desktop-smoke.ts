import {trajectoryGrader} from '../graders/trajectory.ts'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {agentFixture} from '../../tests/fixtures/agent-ui.ts'
import {Host} from '../../composition/host.ts'
import {SystemClock} from '../../adapters/clock/system.ts'

export default scenario({
  id: 'desktop-isolation', version: '1', boundary: 'desktop', modelMode: 'controlled', timeoutMs: 180000, evidenceBytes: 134217728,
  description: 'Actual Windows Electron, an isolated native machine, user message, independent window and retained owner evidence.',
  async run(context) {
    const desktop = await DesktopDriver.open(context)
    const fixture = await agentFixture(join(context.directory, 'machine.sqlite'))
    const token = randomBytes(32).toString('hex')
    const host = new Host(fixture.machine, {token, entry: fixture.entry, clientOrigin: desktop.origin,
      limits: {calls: 64, steps: 256, concurrency: 4, timeout: 120000}}, new SystemClock())
    context.defer('controlled-machine', () => host.close())
    await desktop.run('evals/journeys/smoke.ts', {}, {url: await host.listen(), token})
    await context.evidence.json('provider-requests', {count: fixture.requests.length})
  },
  graders: [trajectoryGrader('desktop/history.bundle'), {id: 'desktop-path', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{answer: string; instances: number; isolatedDraft: boolean}>('desktop/result')
    const requests = await evidence.json<{count: number}>('provider-requests')
    const diagnostics = await evidence.json<unknown[]>('desktop/diagnostics')
    return {status: result.answer === 'assistant: READY' && result.instances === 1 && result.isolatedDraft && requests.count === 1 && !diagnostics.length ? 'pass' : 'fail',
      explanation: 'One explicit user delivery, one provider call and one retained instance across two windows; no page or transport errors.',
      evidence: ['desktop/result', 'provider-requests', 'desktop/diagnostics', 'desktop/history.bundle']}
  }}],
})
