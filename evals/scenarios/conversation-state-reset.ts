import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'conversation-state-reset', version: '1', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 180000, evidenceBytes: 33554432,
  description: 'Reviewed fresh conversation state preserves the original feed, instance, generation and calls without inference or Reset.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/conversation-state-reset.ts')
  },
  graders: [{id: 'fresh-state', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<Record<string, boolean>>('desktop/result')
    return {status: ['retainedHistory', 'freshState', 'noReplay', 'sameInstance', 'sameGeneration'].every(key => result[key] === true) ? 'pass' : 'fail',
      explanation: 'Explicit state replacement appends one reviewed continuation and keeps accepted History.', evidence: ['desktop/result', 'desktop/retained-history.png']}
  }}],
})
