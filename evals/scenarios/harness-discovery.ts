import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {prepareDesktop} from '../windows/platform.ts'
import {join} from 'node:path'

export default scenario({id: 'harness-discovery', version: '2', boundary: 'desktop', modelMode: 'live', timeoutMs: 540000, evidenceBytes: 134217728,
  description: 'Packaged Windows discovers explicitly selected WSL harnesses, adds them through Agents, applies and opens them, and retains two real native-account conversations across restart. No API credential is supplied.',
  async run(context) {
    if (!context.desktop || typeof context.input.previous !== 'string' || typeof context.input.previousIdentity !== 'string')
      throw new Error('Supply the pinned pre-capture desktop to qualify retained agent compatibility')
    const previous = await prepareDesktop(process.cwd(), context.input.previous, context.desktop.node, join(process.cwd(), 'clients/app/node_modules'))
    if (previous.identity !== context.input.previousIdentity) throw new Error('The predecessor artifact changed')
    await context.evidence.json('artifacts', {previous: previous.identity, candidate: context.desktop.identity})
    const desktop = await DesktopDriver.open(context, {credentials: [], previous})
    await desktop.run('evals/journeys/harness-discovery.ts', context.input)
  },
  graders: [{id: 'native-agents', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{agents: {title: string; marker: string; replies: string[]; sameInstance: boolean; draft: boolean}[]; accountRetained: boolean; originalsRetained: boolean; reproduced: boolean}>('desktop/result')
    return {status: result.accountRetained && result.originalsRetained && result.reproduced && result.agents.length === 2 && result.agents.every(agent => agent.sameInstance && agent.draft
      && agent.replies.length === 2 && agent.replies.every(reply => reply.includes(agent.marker))) ? 'pass' : 'fail',
    explanation: 'Pinned predecessor reproduces the delegation regression. The candidate restores both original agents, then adds another native agent directly into chat while preserving existing preparations, two native-account turns and drafts. Does not qualify every installation layout, macOS execution, native tool safety or model task quality.',
    evidence: ['artifacts', 'desktop/originals', 'desktop/reproduced', 'desktop/result', 'desktop/discovery', 'desktop/installed', 'desktop/agents.png', 'desktop/after.png', 'desktop/history.bundle']}
  }}],
})
