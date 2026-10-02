import {createReadStream} from 'node:fs'
import {stat} from 'node:fs/promises'
import {isAbsolute} from 'node:path'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {windowsPath} from '../windows/platform.ts'

export default scenario({
  id: 'desktop-startup-stress', version: '2', boundary: 'desktop', modelMode: 'none',
  timeoutMs: 900000, evidenceBytes: 2147483648,
  description: 'Open a retained stress History in the packaged Windows backend, then reset and observe the new generation.',
  async run(context) {
    const {fixture, records, kind = 'ports'} = context.input
    if (typeof fixture !== 'string' || !isAbsolute(fixture) || !Number.isSafeInteger(records)
      || Number(records) < 10000 || Number(records) > 100000 || !['ports', 'trajectory'].includes(String(kind))
      || (await stat(fixture)).size > 1000000000) throw Error('Expected an absolute canonical stress bundle, 10000–100000 records and ports or trajectory kind')
    await context.evidence.save('fixture', createReadStream(fixture), 'application/vnd.berry.bundle')
    const desktop = await DesktopDriver.open(context)
    await desktop.run('evals/journeys/startup-stress.ts', {fixture: windowsPath(fixture), records, kind})
  },
  graders: [{id: 'startup-reset', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<{records: number; observed: number; openMs: number; resetMs: number;
      before: string; after: string; generationBefore: number; generationAfter: number}>('desktop/result')
    return {status: result.records === result.observed && result.before === result.after
      && result.generationAfter > result.generationBefore && result.openMs < 30000 && result.resetMs < 30000 ? 'pass' : 'fail',
      explanation: 'The packaged native backend must open all retained fixture records and reset to the next generation within separate 30 second local ceilings.',
      evidence: ['fixture', 'desktop/before-reset.bundle', 'desktop/result', 'desktop/history.bundle'],
      metrics: {records: result.records, openMs: result.openMs, resetMs: result.resetMs}}
  }}],
})
