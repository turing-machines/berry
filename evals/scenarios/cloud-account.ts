import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'cloud-account', version: '13', boundary: 'desktop', modelMode: 'none', timeoutMs: 480000,
  description: 'Require sign-in before loading the packaged workspace, including independent windows, restart, revocation, uncertain logout and the complete email lifecycle with retained data.',
  evidenceBytes: 33554432,
  async run(context) {const desktop = await DesktopDriver.open(context, {credentials: []}); await desktop.run('evals/journeys/cloud-account.ts')},
  graders: [{id: 'native-account-management', version: '12', required: true, async assess(evidence) {
    const value = await evidence.json<Record<string, boolean | string>>('desktop/result')
    const checks = ['immediateShell', 'accountDuringMachineLoad', 'navigationRetainedDuringConnection', 'builtIn', 'nativeForms', 'avatar', 'keyboard', 'signup', 'verification', 'signIn', 'profile', 'uncertainLogout', 'repeatLogin', 'reset', 'retained', 'noHostedAllocation', 'socialAuthorization',
      'loginRequired', 'noProtectedFetch', 'independentWindow', 'deepLinkLocked', 'logoutHides', 'revokedSession', 'draftRetained',
      'serverSelection', 'devCloudPreset', 'originIsolation', 'returnToServer', 'developerSettings',
      'machineResetKeepsAccount', 'machineResetKeepsSession', 'machineResetKeepsEnrollment', 'machineResetKeepsConnections', 'machineRefusalKeepsSignIn', 'homeReadyWithoutEnvironment', 'temporaryCloudLoss', 'automaticSessionRecovery',
      'compactHeader', 'contextualMenu', 'menuKeyboard', 'narrowMenu', 'clientTransportLoss', 'noModelInference']
    return {status: checks.every(key => value[key] === true) && value.service === 'controlled-http-fixture' ? 'pass' : 'fail',
      explanation: 'The actual packaged client and machine use a controlled HTTP account peer, including social-provider discovery, external-browser IPC and proof-bound native return. Email verification and provider approval are controlled; this is not real Google/Apple, email delivery, payment or inference acceptance.',
      evidence: ['desktop/result', 'desktop/account-during-machine-load.png', 'desktop/reopened', 'desktop/welcome.png', 'desktop/welcome-narrow.png', 'desktop/connected.png', 'desktop/account-menu.png',
        'desktop/account-interrupted.png', 'desktop/agent-menu.png', 'desktop/agent-menu-narrow.png', 'desktop/inference/before-reset', 'desktop/inference/after-reset', 'desktop/history.bundle']}
  }}],
})
