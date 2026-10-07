import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'configured-agents', version: '3', boundary: 'desktop', modelMode: 'none', timeoutMs: 180000, evidenceBytes: 67108864,
  description: 'Configured public agents remain visible before provider setup, and removing pending content survives an isolated restart.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/configured-agents.ts')
  },
  graders: [{id: 'configured-agents', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<{configured: string[]; remaining: string[]; instances: number; sameMachine: boolean}>('desktop/result')
    const inspections = await evidence.json<{package: {agents: Record<string, {title: string}>}}[]>('desktop/pending-inspections')
    const inspected = inspections.flatMap(item => Object.values(item.package.agents).map(agent => agent.title)).sort()
    return {status: inspected.join(',') === result.configured.join(',') && result.configured.join(',') === 'Agent Builder,Assistant'
      && result.remaining.join(',') === 'Assistant' && result.instances === 0 && result.sameMachine ? 'pass' : 'fail',
      explanation: 'Saved public declarations are visible and inspectable through the packaged loader without model credentials; setup details and bundle removal use the existing owners, with no execution.',
      evidence: ['desktop/result', 'desktop/pending-inspections', 'desktop/home.png', 'desktop/agents.png', 'desktop/setup.png', 'desktop/history.bundle']}
  }}],
})
