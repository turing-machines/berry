import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {uxGrader} from '../graders/ux.ts'

// Version 2 runs through the packaged application with recorded steps, so the
// journey is reviewed screen by screen; the acceptance is that of version 1.
export default scenario({id: 'consumer-website', version: '2', boundary: 'desktop', modelMode: 'live', timeoutMs: 2400000, assessmentTimeoutMs: 600000, evidenceBytes: 536870912,
  description: 'A consumer asks the default Assistant on the home screen, in Russian, for a website and gets a served site with generated photorealistic images and a looping hero video, without setup, access cards or follow-up messages.',
  async run(context) {
    const desktop = await DesktopDriver.open(context)
    await desktop.run('evals/journeys/consumer-website.ts')
  },
  graders: [{id: 'consumer-website', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean}>('desktop/acceptance')
    return {status: result.passed ? 'pass' : 'fail', explanation: 'One message yields a served site whose page autoplays a looping generated video and loads generated images; no follow-up, access card or machine survey.',
      evidence: ['desktop/acceptance', 'desktop/result', 'desktop/requests/request'].filter(name => evidence.index.entries.some(entry => entry.name === name))}
  }}, uxGrader()],
})
