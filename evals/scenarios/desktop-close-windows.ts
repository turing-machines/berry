import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'desktop-close-windows', version: '1', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 120000, evidenceBytes: 8388608,
  description: 'Original packaged Electron exit remains observable after Playwright disposes its application dispatcher.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: [], account: 'external'})
    await desktop.run('evals/journeys/desktop-close.ts')
  },
  graders: [{id: 'original-application-exit', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<any>('desktop/result')
    const closed = await evidence.json<any>('desktop/closed/1')
    const diagnostics = await evidence.json<any[]>('desktop/diagnostics')
    assert.equal(result.cleanupReturned, true)
    assert.equal(result.exit.code, 0); assert.equal(result.exit.signal, null)
    assert.equal(closed.pid, result.pid); assert.equal(closed.code, 0); assert.equal(closed.signal, null)
    const exits = diagnostics.filter(value => value.type === 'desktop-process-exit')
    assert.equal(exits.length, 1); assert.equal(exits[0].pid, result.pid); assert.equal(exits[0].code, 0)
    return {status: 'pass', explanation: 'The original process exit is retained and repeated session cleanup joins an already closed application without accessing a disposed Playwright dispatcher.',
      evidence: ['desktop/result', 'desktop/closed/1', 'desktop/diagnostics']}
  }}],
})
