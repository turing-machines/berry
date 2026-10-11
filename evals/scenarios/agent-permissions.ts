import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'agent-permissions', version: '1', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 180000, evidenceBytes: 67108864,
  description: 'Packaged conversation permission card: live grant, pending revoke, lost acknowledgement, reload and retained site context.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/agent-permissions.ts')
  },
  graders: [{id: 'permissions', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{effects: string[]; instances: number; errors: string[]; provider: string;
      settings: {status: string; permissions: string[]}}>('desktop/result')
    return {status: result.effects.length === 1 && result.effects[0] === 'balance' && result.instances === 1
      && result.provider === 'controlled' && !result.errors.length && result.settings.status === 'applied'
      && !result.settings.permissions.includes('higgsfield.mcp') ? 'pass' : 'fail',
      explanation: 'The same conversation changes Tool access only on the user gesture, preserves context and recovers a lost receipt without replaying an effect.',
      evidence: ['desktop/result', 'desktop/permission-card.png', 'desktop/revoked-in-same-conversation.png', 'desktop/permission-history.bundle']}
  }}],
})
