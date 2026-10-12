import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'agent-permissions', version: '1', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 180000, evidenceBytes: 67108864,
  description: 'Malformed inline UI recovery and a validated permission card: workflow grant inheritance, pending revoke, lost acknowledgement, reload and retained site context.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/agent-permissions.ts')
  },
  graders: [{id: 'permissions', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{effects: string[]; instances: number; errors: string[]; provider: string;
      nestedCalls: {parentCallId: string; permissions: string[]}[];
      settings: {status: string; permissions: string[]}}>('desktop/result')
    return {status: result.effects.length === 1 && result.effects[0] === 'balance' && result.instances === 1
      && result.provider === 'controlled' && !result.errors.length && result.settings.status === 'applied'
      && !result.settings.permissions.includes('higgsfield.mcp')
      && result.nestedCalls.some(call => call.parentCallId && call.permissions.includes('higgsfield.mcp')) ? 'pass' : 'fail',
      explanation: 'Invalid UI preserves prose without showing JSON or rerunning the model. A later validated card changes access only on the user gesture, preserves context and recovers a lost receipt without replaying an effect.',
      evidence: ['desktop/result', 'desktop/invalid-interface.png', 'desktop/permission-card.png', 'desktop/revoked-in-same-conversation.png', 'desktop/permission-history.bundle']}
  }}],
})
