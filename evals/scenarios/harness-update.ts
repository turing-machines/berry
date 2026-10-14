import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'harness-update', version: '1', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 360000, evidenceBytes: 134217728,
  description: 'Discovered ACP agent login and reviewed update through the actual Windows client retain two original chats, native sessions and drafts.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/harness-update.ts')
  },
  graders: [{id: 'continuity', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<Record<string, unknown>>('desktop/result')
    return {status: ['login', 'selectorDuringLogin', 'progress', 'existingChats', 'nativeContinuity', 'drafts', 'originalHistory', 'reload']
      .every(key => result[key] === true) && result.prompts === 4 ? 'pass' : 'fail',
      explanation: 'Real discovery, authentication, update and restart with a controlled ACP peer; no paid inference or user profile mutations.',
      evidence: ['desktop/result', 'desktop/updated-chats.png']}
  }}],
})
