import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'mcp-connections', version: '3', boundary: 'desktop', modelMode: 'none',
  description: 'A packaged Windows host activates resident MCP through Services, warms schemas, restores after restart and refuses stale dynamic contracts.',
  timeoutMs: 240000, evidenceBytes: 67108864,
  async run(context) {const desktop = await DesktopDriver.open(context, {credentials: []}); await desktop.run('evals/journeys/mcp-connections.ts')},
  graders: [{id: 'connection-contract', version: '3', required: true, async assess(evidence) {
    const result = await evidence.json<{deniedBeforeStart: boolean; residentRestored: boolean; staleRefused: boolean; forgottenAfterRestart: boolean; effects: string; launches: string; residentEffects: string; residentLaunches: string; residentLists: string; modernEffects: string; modernLaunches: string; modernLists: string}>('desktop/result')
    return {status: result.deniedBeforeStart && result.residentRestored && result.staleRefused && result.forgottenAfterRestart && result.effects === 'exact value\n' && result.launches === 'once\nonce\n'
      && result.modernEffects === 'modern before restart\nmodern after restart\n' && result.modernLaunches === 'once\nonce\n' && result.modernLists === 'once\nonce\n'
      && result.residentEffects === 'before restart\nafter restart\n' && result.residentLaunches === 'once\nonce\n' && result.residentLists === 'once\nonce\n' ? 'pass' : 'fail',
      explanation: 'Both legacy and modern-only configured processes and catalogs restore before agent use. Dynamic connections require explicit replacement; an accepted old operation cannot use its successor. No model quality or third-party service reliability is inferred.',
      evidence: ['desktop/result', 'desktop/catalogs', 'desktop/history.bundle']}
  }}],
})
