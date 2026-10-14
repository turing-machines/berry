import assert from 'node:assert/strict'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {prepareDesktop} from '../windows/platform.ts'

export default scenario({id: 'desktop-release-transition', version: '1', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 240000, evidenceBytes: 33554432,
  description: 'An actual predecessor profile upgrades component contracts and host catalog through public owners, retains its conversation and shared State, and survives restart.',
  async run(context) {
    assert.ok(context.desktop && typeof context.input.previous === 'string' && typeof context.input.previousIdentity === 'string')
    const previous = await prepareDesktop(process.cwd(), context.input.previous, context.desktop.node, join(process.cwd(), 'clients/app/node_modules'))
    assert.equal(previous.identity, context.input.previousIdentity)
    const desktop = await DesktopDriver.open(context, {credentials: [], previous})
    await desktop.run('evals/journeys/desktop-release-transition.ts')
  },
  graders: [{id: 'retained-release', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<Record<string, unknown>>('desktop/result')
    for (const key of ['sameInstance','sameHistory','originalValueRetained','restarted']) assert.equal(result[key], true)
    assert.equal(result.nativeAliasesAdded, false)
    return {status: 'pass', explanation: 'Public component, configuration, permission, preparation and continuation owners retain the same instance, original evidence and State through an actual packaged replacement and restart.', evidence: ['desktop/result']}
  }}],
})
