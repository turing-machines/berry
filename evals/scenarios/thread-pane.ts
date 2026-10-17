import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'thread-pane', version: '1', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 180000, evidenceBytes: 67108864,
  description: 'Packaged Windows client and a controlled machine: a thread card with its live state opens the thread beside the conversation, from the window top, with the conversation\'s own feed and composer; a thread opened from the thread goes back; a narrow window shows the thread over the conversation.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/thread-pane.ts')
  },
  graders: [{id: 'thread-pane', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{instances: number; modelCalls: number; errors: string[]}>('desktop/result')
    return {status: result.instances === 3 && result.modelCalls === 0 && !result.errors.length ? 'pass' : 'fail',
      explanation: 'The shared journey opens, sends in, nests, closes and narrows the thread pane without page errors or inference.',
      evidence: ['desktop/result', 'desktop/thread-card.png', 'desktop/thread-pane.png', 'desktop/thread-nested.png', 'desktop/thread-pane-narrow.png']}
  }}],
})
