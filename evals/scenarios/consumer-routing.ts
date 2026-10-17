import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {uxGrader} from '../graders/ux.ts'

// What each acceptance check stands for, in the words of the explanation.
const expectations: Readonly<Record<string, string>> = {
  routed: 'every thread delivery of the home Assistant completed, one started the only thread with the inventory agent and a later one continued it',
  produced: 'that conversation of the inventory agent produced each count after its question',
  returned: 'the home conversation showed each count on screen after its question and after the inventory agent produced it',
  unprompted: 'no nudge from the person was needed',
  noCards: 'no access or question card appeared',
}

export default scenario({id: 'consumer-routing', version: '3', boundary: 'desktop', modelMode: 'live', timeoutMs: 1800000, assessmentTimeoutMs: 600000, evidenceBytes: 536870912,
  description: 'A consumer asks the home Assistant how much stock is on a warehouse shelf, which only an installed inventory agent knows; the question becomes a thread with that agent, it answers, and the answer comes back to the home conversation, as does the answer to a follow-up about another shelf in the same thread, without nudges, setup or access cards.',
  async run(context) {
    const desktop = await DesktopDriver.open(context)
    await desktop.run('evals/journeys/consumer-routing.ts')
  },
  graders: [{id: 'consumer-routing', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean; checks: Readonly<Record<string, boolean>>}>('desktop/acceptance')
    const failed = Object.keys(expectations).filter(name => result.checks[name] !== true)
    return {status: result.passed && !failed.length ? 'pass' : 'fail',
      explanation: failed.length ? `Not met: ${failed.map(name => expectations[name]).join('; ')}.` : `Met: ${Object.values(expectations).join('; ')}.`,
      evidence: ['desktop/acceptance', 'desktop/result', 'desktop/setup', 'desktop/requests/request', 'desktop/requests/follow-up']
        .filter(name => evidence.index.entries.some(entry => entry.name === name))}
  }}, uxGrader()],
})
