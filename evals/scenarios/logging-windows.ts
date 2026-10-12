import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {parseLog} from '../../utils/log.ts'

export default scenario({id: 'logging-windows', version: '3', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 180000, evidenceBytes: 33554432,
  description: 'Actual packaged runtime, shell and renderer diagnostics, private sentinel refusal, original machine restoration and retained process runs.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/logging.ts')
  },
  graders: [{id: 'packaged-log-records', version: '3', required: true, async assess(evidence) {
    const result = await evidence.json<{restartRetained: boolean; payloadExcluded: boolean; rendererFailureObserved: boolean; diagnosticAdmissionRefused: boolean}>('desktop/result')
    assert.equal(result.restartRetained, true); assert.equal(result.payloadExcluded, true); assert.equal(result.rendererFailureObserved, true)
    assert.equal(result.diagnosticAdmissionRefused, true)
    const files = ['desktop/logs/desktop.jsonl', 'desktop/logs/runtime.jsonl']
    for (const name of files) {
      const text = new TextDecoder().decode(await evidence.bytes(name))
      assert.equal(/private-logging-|private-renderer-/.test(text), false)
      const records = text.trimEnd().split('\n').map(line => {const record = parseLog(line); assert.ok(record); return record})
      assert.equal(records.filter(record => record.name === 'process.started').length, 2)
      assert.equal(records.filter(record => record.name === 'process.stopped').length, 2)
      assert.ok(records.some(record => record.severityText === 'debug'), 'The ordinary desktop driver selects debug diagnostics')
    }
    return {status: 'pass', explanation: 'The packaged shell, renderer and runtime record the original artifact, two distinct process lifetimes and a retained machine; refused input and error text do not enter structured records. This is controlled local behavior, not live provider quality.',
      evidence: ['desktop/result', ...files, 'desktop/logs/desktop-first', 'desktop/logs/runtime-first']}
  }}],
})
