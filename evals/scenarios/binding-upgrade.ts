import {join} from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {prepareDesktop} from '../windows/platform.ts'

export default scenario({
  id: 'binding-upgrade', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 360000, evidenceBytes: 134217728,
  description: 'Upgrade accepted Windows agents from a pinned predecessor, then activate audio without changing their preparations or authority.',
  async run(context) {
    if (!context.desktop || typeof context.input.previous !== 'string' || typeof context.input.previousIdentity !== 'string')
      throw new Error('Supply the completed predecessor distribution and its expected manifest SHA-256')
    const previous = await prepareDesktop(process.cwd(), context.input.previous, context.desktop.node, join(process.cwd(), 'clients/app/node_modules'))
    if (previous.identity !== context.input.previousIdentity) throw new Error('The predecessor artifact changed')
    await context.evidence.json('artifacts', {previous: previous.identity, candidate: context.desktop.identity})
    const desktop = await DesktopDriver.open(context, {credentials: [], previous})
    await desktop.run('evals/journeys/binding-upgrade.ts')
  },
  graders: [{id: 'retained-binding-upgrade', version: '1', required: true, async assess(evidence) {
    const before = await evidence.json<any>('desktop/before'), after = await evidence.json<any>('desktop/after')
    const disabled = await evidence.json<any>('desktop/disabled'), review = await evidence.json<any>('desktop/review')
    const artifacts = await evidence.json<any>('artifacts')
    const equal = (value: any) => before.machine === value.machine && isDeepStrictEqual(before.selections, value.selections)
      && isDeepStrictEqual(before.preparations, value.preparations) && isDeepStrictEqual(before.instances, value.instances)
      && isDeepStrictEqual(before.permissions, value.permissions)
      && isDeepStrictEqual(before.agents.map((agent: any) => agent.id), value.agents.map((agent: any) => agent.id))
    const ok = artifacts.previous !== artifacts.candidate && before.agents.length === 2 && before.agents.every((agent: any) => agent.available)
      && equal(after) && equal(disabled) && after.agents.every((agent: any) => agent.available)
      && disabled.agents.every((agent: any) => agent.available) && after.audio === 'ready'
      && before.agents.every((agent: any) => review.applications.some((item: any) => item.id === agent.selection.id))
      && after.dispatches === 0 && disabled.dispatches === 0
    return {status: ok ? 'pass' : 'fail', explanation: 'Requires two original public agents, unchanged accepted preparations, selections, idle instances and host permissions across a real predecessor/candidate transition and audio activation/loss. No model call or microphone capture is allowed; hardware and arbitrary old versions remain outside this witness.',
      evidence: ['artifacts', 'desktop/before', 'desktop/review', 'desktop/after', 'desktop/disabled', 'desktop/history.bundle']}
  }}],
})
