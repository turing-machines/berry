import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {uxGrader} from '../graders/ux.ts'

// Version 2 runs through the packaged application with recorded steps, so the
// journey is reviewed screen by screen; the acceptance is that of version 1.
export default scenario({id: 'consumer-calorie-tracker', version: '2', boundary: 'desktop', modelMode: 'live', timeoutMs: 3600000, assessmentTimeoutMs: 600000, evidenceBytes: 536870912,
  description: 'A consumer asks Agent Builder for a calorie tracker and gets an installed agent whose web page accepts a real food photo, reports calories and keeps the diary across reloads.',
  async run(context) {
    const desktop = await DesktopDriver.open(context)
    await desktop.run('evals/journeys/consumer-calorie-tracker.ts')
  },
  graders: [{id: 'consumer-calorie-tracker', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean}>('desktop/acceptance')
    return {status: result.passed ? 'pass' : 'fail', explanation: 'One request yields an installed agent and a running page that recognizes an uploaded food photo with calories and keeps it after reload, without follow-ups or page errors.',
      evidence: ['desktop/acceptance', 'desktop/result', 'desktop/requests/request', 'desktop/tracker-uploaded.png'].filter(name => evidence.index.entries.some(entry => entry.name === name))}
  }}, uxGrader()],
})
