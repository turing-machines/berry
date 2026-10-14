import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'runtime-readiness', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 240000, evidenceBytes: 67108864,
  description: 'Actual packaged Home and Reset remain interactive while a selected trusted component acquisition is blocked; late startup retains the same composer and draft.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/runtime-readiness.ts')
  },
  graders: [{id: 'runtime-readiness', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<Record<string, unknown>>('desktop/result')
    const checks = ['retainedChatDuringAcquisition', 'freshChatDuringAcquisition', 'resetCancelledOriginal', 'draftRetained', 'sameComposer', 'noInference']
    return {status: checks.every(key => result[key] === true) && result.requests === 2 && result.aborted === 1 ? 'pass' : 'fail',
      explanation: 'A real selected Component waits on an owned loopback supplier across restart and Reset; the packaged client exposes both chats and preserves the composer without inference.',
      evidence: ['desktop/result', 'desktop/retained-chat-pending.png', 'desktop/fresh-chat-pending.png', 'desktop/ready-chat.png']}
  }}],
})
