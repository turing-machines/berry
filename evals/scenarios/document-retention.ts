import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'document-retention', version: '1', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 180000, evidenceBytes: 33554432,
  description: 'Packaged runtime retains late Tool catalogs and their closure through model read, continuation and preparation restoration.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/document-retention.ts')
  },
  graders: [{id: 'document-retention', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{results: {nested: boolean; requests: number; effects: number; retained: boolean; restored: boolean}[];
      restartRetained: boolean}>('desktop/result')
    assert.equal(result.restartRetained, true)
    assert.deepEqual(result.results.map(item => item.nested), [false, true])
    for (const item of result.results) {
      assert.equal(item.requests, 2); assert.equal(item.effects, 0)
      assert.equal(item.retained, true); assert.equal(item.restored, true)
    }
    return {status: 'pass', explanation: 'Both the plain catalog from the observed failure and a linked catalog survive the packaged runtime preparation, read and next decision with no resource effects. Application identity survives restart.', evidence: ['desktop/result']}
  }}],
})
