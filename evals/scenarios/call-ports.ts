import {isDeepStrictEqual} from 'node:util'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({
  id: 'call-ports', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 180000, evidenceBytes: 67108864,
  description: 'Owned child Port IO in a real packaged Windows machine, without model calls or physical capture.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/call-ports.ts')
  },
  graders: [{id: 'owned-call-io', version: '1', required: true, async assess(evidence) {
    const before = await evidence.json<any>('desktop/completed'), port = await evidence.json<any>('desktop/port')
    const result = before.outcome?.content
    const ok = before.outcome?.status === 'completed' && result?.first.outcome === null
      && isDeepStrictEqual(result?.first.records[0]?.content, {original: 'retained-before-completion'})
      && result?.sent.accepted === true && isDeepStrictEqual(result?.result, {observed: {finish: true}})
      && result?.last.outcome?.status === 'completed' && result?.last.remaining === 0
      && port.records.filter((record: any) => record.direction === 'input').length === 1
      && before.calls.filter((call: any) => call.childId).length === 1
      && isDeepStrictEqual(before, await evidence.json('desktop/restored'))
      && isDeepStrictEqual(port, await evidence.json('desktop/restored-port'))
    return {status: ok ? 'pass' : 'fail', explanation: 'Requires retained output before child completion, one admitted input, the observed reply, one child and unchanged execution/Port after a packaged-machine restart. No microphone, provider, agent quality or autonomous lifetime is certified.',
      evidence: ['desktop/completed', 'desktop/port', 'desktop/restored', 'desktop/restored-port', 'desktop/history.bundle']}
  }}],
})
