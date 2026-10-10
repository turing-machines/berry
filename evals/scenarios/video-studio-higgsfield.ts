import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {setTimeout as delay} from 'node:timers/promises'

export default scenario({id: 'video-studio-higgsfield', version: '3', boundary: 'desktop', modelMode: 'live',
  timeoutMs: 900000, evidenceBytes: 134217728,
  description: 'The packaged Video Studio discovers its connected Higgsfield resource, collects an original video through the conversation and retains it after restart without generation.',
  async run(context) {
    await delay(20000, undefined, {signal: context.signal})
    try {
      const desktop = await DesktopDriver.open(context, {credentials: ['OPENROUTER_API_KEY'], observerCredentials: ['HIGGSFIELD_CLI_SECRET']})
      await desktop.run('evals/journeys/video-studio-higgsfield.ts', context.input)
    } finally {await delay(20000)}
  },
  graders: [{id: 'original-video-through-conversation', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{connected: boolean; discovered: boolean; originalCollected: boolean; retained: boolean; restarted: boolean; editable: boolean}>('desktop/result')
    return {status: result.connected && result.discovered && result.originalCollected && result.retained && result.restarted && result.editable ? 'pass' : 'fail',
      explanation: 'Requires a real packaged conversation, the original provider job, digest-equal video bytes and inert restart. No new paid generation or provider-wide availability is established.',
      evidence: ['desktop/result', 'desktop/calls', 'desktop/media', 'desktop/history.bundle', 'desktop/studio.png']}
  }}],
})
