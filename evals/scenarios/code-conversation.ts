import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import type {HistoryPage} from '../../clients/shared/api.ts'

export default scenario({id: 'code-conversation', version: '1', boundary: 'desktop', modelMode: 'controlled',
  description: 'A packaged code agent uses Conversation, retains its draft and exact instance across Windows restart, and emits each response once.',
  timeoutMs: 240000, evidenceBytes: 67108864,
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: ['OPENROUTER_API_KEY']})
    await desktop.run('evals/journeys/code-conversation.ts')
  },
  graders: [{id: 'continuity', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{instance: string; after: string; instances: number}>('desktop/result')
    const history = await evidence.json<HistoryPage>('desktop/conversation')
    const text = JSON.stringify(history)
    return {status: result.instances === 1 && result.instance === result.after && text.includes('Reply 1: First') && text.includes('Reply 2: Second') ? 'pass' : 'fail',
      explanation: 'The native code composition reaches the ordinary Conversation UI and keeps its retained instance through restart. No external harness, model inference or native approval is exercised.',
      evidence: ['desktop/result', 'desktop/conversation', 'desktop/before.png', 'desktop/after.png', 'desktop/history.bundle']}
  }}],
})
