import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'agent-permissions', version: '2', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 180000, evidenceBytes: 67108864,
  description: 'Malformed inline UI recovery and a validated permission card: workflow grant inheritance, pending revoke, lost acknowledgement, reload and retained site context.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/agent-permissions.ts')
  },
  graders: [{id: 'permissions', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<{effects: string[]; instances: number; errors: string[]; provider: string;
      nestedCalls: {parentCallId: string; permissions: string[]}[];
      continuity: {stableView: boolean; historicalCards: number; updatedCards: number};
      settings: {status: string; permissions: string[]}}>('desktop/result')
    return {status: result.effects.length === 1 && result.effects[0] === 'balance' && result.instances === 1
      && result.provider === 'controlled' && !result.errors.length && result.settings.status === 'applied'
      && !result.settings.permissions.includes('higgsfield.mcp')
      && result.continuity.stableView && result.continuity.historicalCards === 1 && result.continuity.updatedCards === 1
      && result.nestedCalls.some(call => call.parentCallId && call.permissions.includes('higgsfield.mcp')) ? 'pass' : 'fail',
      explanation: 'Access changes preserve mounted messages and complete instance Activity. Explicit card revisions retain inert earlier documents through reload. Invalid UI, grant inheritance and lost receipts preserve context and effects.',
      evidence: ['desktop/result', 'desktop/invalid-interface.png', 'desktop/permission-card.png', 'desktop/revoked-in-same-conversation.png', 'desktop/retained-card-history.png', 'desktop/permission-history.bundle']}
  }}],
})
