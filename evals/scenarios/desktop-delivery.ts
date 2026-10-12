import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'desktop-delivery', version: '1', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 120000, evidenceBytes: 33554432,
  description: 'Windows launch excludes installer PATH/HOME; the packaged machine and exact Tools survive reopening.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/desktop-delivery.ts')
  },
  graders: [{id: 'delivery-environment', version: '1', required: true, async assess(evidence) {
    const launch = await evidence.json<Record<string, unknown>>('desktop/launch-environment')
    const result = await evidence.json<Record<string, unknown>>('desktop/result')
    for (const name of ['installerPathExcluded', 'installerHomeExcluded', 'userProfileRetained', 'installerPipesReleased']) assert.equal(launch[name], true)
    assert.equal(result.sameTargets, true); assert.equal(result.restartRetained, true)
    return {status: 'pass', explanation: 'Native launch replaces transient installer variables with the Windows user environment; packaged restart retains the machine and exact Tool inventory.',
      evidence: ['desktop/launch-environment', 'desktop/result']}
  }}],
})
