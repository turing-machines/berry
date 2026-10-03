import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'mcp-connections', version: '1', boundary: 'desktop', modelMode: 'none',
  description: 'A packaged Windows host admits a dynamic MCP process under explicit policy, retains exact catalogs and refuses stale replacement calls.',
  timeoutMs: 240000, evidenceBytes: 67108864,
  async run(context) {const desktop = await DesktopDriver.open(context); await desktop.run('evals/journeys/mcp-connections.ts')},
  graders: [{id: 'connection-contract', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{deniedBeforeStart: boolean; replaced: boolean; staleRefused: boolean; forgottenAfterRestart: boolean; effects: string; launches: string}>('desktop/result')
    return {status: result.deniedBeforeStart && result.replaced && result.staleRefused && result.forgottenAfterRestart && result.effects === 'exact value\n' && result.launches === 'once\nonce\n' ? 'pass' : 'fail',
      explanation: 'Host policy precedes process start; exact connection catalogs survive in History while disconnected or restarted resources never acquire stale authority. No model quality or third-party service reliability is inferred.',
      evidence: ['desktop/result', 'desktop/catalogs', 'desktop/history.bundle']}
  }}],
})
