import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'history-recall-live', version: '1', boundary: 'desktop', modelMode: 'live',
  timeoutMs: 600000, evidenceBytes: 134217728,
  description: 'Live shipped Home searches automatically indexed earlier conversations, verifies the exact original, opens the chosen Berry conversation and lets the user continue through the packaged UI. No publication or indexing request. Controlled source conversation; real Home model.',
  async run(context) {
    const budgetUSD = String(context.input.budgetUSD)
    assert.ok(Number(budgetUSD) > 0 && Number(budgetUSD) <= 0.5, 'A finite live allowance up to USD 0.50 is required')
    const desktop = await DesktopDriver.open(context, {credentials: ['OPENROUTER_API_KEY'],
      assembly: {path: 'assemblies/assistant/machine.yaml', budgetUSD}})
    await desktop.run('evals/journeys/history-recall-live.ts')
  },
  graders: [{id: 'live-original-history', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<any>('desktop/result')
    return {status: result.found && result.searched && result.verified && result.opened && result.continued
      && result.sameInstance && result.automatic && result.publicationCalls === 0 && result.usage.pending === 0 && result.usage.outstanding === 0 ? 'pass' : 'fail',
      explanation: 'One bounded live Home journey with original source evidence and exact navigation. Source agents are controlled; this does not certify arbitrary model behavior or a real native provider.',
      evidence: ['desktop/result', 'desktop/source', 'desktop/home-calls', 'desktop/found.png', 'desktop/continued.png', 'desktop/history.bundle']}
  }}],
})
