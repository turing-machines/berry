import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'harness-discovery', version: '1', boundary: 'desktop', modelMode: 'live', timeoutMs: 540000, evidenceBytes: 134217728,
  description: 'Packaged Windows discovers explicitly selected WSL harnesses, adds them through Agents, applies and opens them, and retains two real native-account conversations across restart. No API credential is supplied.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/harness-discovery.ts', context.input)
  },
  graders: [{id: 'native-agents', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{agents: {title: string; marker: string; replies: string[]; sameInstance: boolean; draft: boolean}[]; accountRetained: boolean}>('desktop/result')
    return {status: result.accountRetained && result.agents.length === 2 && result.agents.every(agent => agent.sameInstance && agent.draft
      && agent.replies.length === 2 && agent.replies.every(reply => reply.includes(agent.marker))) ? 'pass' : 'fail',
    explanation: 'Actual Windows Add, apply/open, two native-account text turns per selected WSL agent and exact instance/draft retention. Does not qualify every installation layout, macOS execution, native tool safety or model task quality.',
    evidence: ['desktop/result', 'desktop/discovery', 'desktop/installed', 'desktop/agents.png', 'desktop/after.png', 'desktop/history.bundle']}
  }}],
})
