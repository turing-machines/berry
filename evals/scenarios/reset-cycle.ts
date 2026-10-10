import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {trajectoryGrader} from '../graders/trajectory.ts'

export default scenario({id: 'reset-cycle', version: '1', boundary: 'desktop', modelMode: 'live', timeoutMs: 600000, evidenceBytes: 67108864,
  description: 'Packaged sign-in, real Home reply, Reset, real fresh reply and restart without environment keys, preserving account and other machines.',
  async run(context) {
    const localDevelopment = context.input.localDevelopment === true
    const desktop = await DesktopDriver.open(context, {credentials: ['OPENROUTER_API_KEY'], ...(localDevelopment ? {account: 'external' as const} : {})})
    await desktop.run('evals/journeys/reset-cycle.ts', {localDevelopment})
  },
  graders: [{...trajectoryGrader('desktop/before-reset.bundle'), id: 'trajectory-before-reset'}, trajectoryGrader('desktop/history.bundle'),
    {id: 'complete-reset-cycle', version: '1', required: true, async assess(evidence) {
      const result = await evidence.json<{answers: {execution: string; marker: string}[]; resetReadyMs: number;
        accountRetained: boolean; otherMachinesRetained: boolean | null; accountService: string; setupRetained: boolean; oldHistoryErased: boolean;
        restartRetainsConversation: boolean; noEnvironmentAfterRestart: boolean; explicitRelogin: boolean}>('desktop/result')
      return {status: result.answers.length === 3 && result.answers[0]!.execution !== result.answers[1]!.execution
        && result.answers[1]!.execution === result.answers[2]!.execution && result.resetReadyMs > 0
        && result.accountRetained && (result.otherMachinesRetained || result.accountService === 'local-development-better-auth') && result.setupRetained && result.oldHistoryErased
        && result.restartRetainsConversation && result.noEnvironmentAfterRestart && result.explicitRelogin ? 'pass' : 'fail',
        explanation: 'Three actual model replies across Reset and packaged restart with the same account, enrollment revision and configured custody. The result identifies the selected account service; other-machine preservation is qualified separately by the controlled account journey.',
        evidence: ['desktop/result', 'desktop/before-reset.bundle', 'desktop/history.bundle', 'desktop/after-restart.png']}
    }}],
})
