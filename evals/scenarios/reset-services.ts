import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {trajectoryGrader} from '../graders/trajectory.ts'

export default scenario({id: 'reset-services', version: '2', boundary: 'desktop', modelMode: 'none', timeoutMs: 300000, evidenceBytes: 67108864,
  description: 'Lost service-owner receipt cannot block Reset: automatic fresh Home, retained account/configuration, erased drafts/workspace, repeat Reset and restart.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: ['OPENROUTER_API_KEY']})
    await desktop.run('evals/journeys/reset-services.ts')
  },
  graders: [trajectoryGrader('desktop/history.bundle'), {id: 'reset-services', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<Record<string, unknown>>('desktop/result')
    const checks = ['failedServiceCloseExercised', 'accountRetained', 'configurationRetained', 'quietReset', 'automaticHome', 'draftErased',
      'workspaceErased', 'evidenceRetained', 'repeatedReset', 'restarted', 'exactAgentsRetained', 'exactNativeTargetsRetained']
    return {status: checks.every(key => result[key] === true) ? 'pass' : 'fail',
      explanation: 'Actual packaged Reset crosses a controlled lost-terminal-receipt failure in an isolated profile, without model inference.',
      evidence: ['desktop/result', 'desktop/fault', 'desktop/before-fault.bundle', 'desktop/before-reset.bundle', 'desktop/history.bundle', 'desktop/fresh-home.png']}
  }}],
})
