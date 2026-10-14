import assert from 'node:assert/strict'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'harness-sessions-live', version: '2', boundary: 'desktop', modelMode: 'live',
  timeoutMs: 1200000, evidenceBytes: 268435456,
  description: 'Actual packaged Home and native WSL models discover conversations created by the CLIs outside Berry, open selected history, recall its hidden marker, and reopen the same instance after a desktop restart. All user messages enter through the visible composer.',
  async run(context) {
    const budget = String(context.input.budgetUSD)
    assert.ok(Number(budget) > 0 && Number(budget) <= 3, 'Finite Home allowance up to USD 3; native account quotas are separate')
    assert.equal(context.input.location, 'WSL · Ubuntu-22.04')
    const desktop = await DesktopDriver.open(context, {credentials: ['OPENROUTER_API_KEY'], nativeHome: String(context.input.nativeHome),
      assembly: {path: 'assemblies/assistant/machine.yaml', budgetUSD: budget}})
    await desktop.run('evals/journeys/harness-sessions-live.ts', context.input)
  },
  graders: [{id: 'live-user-session-continuity', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<any>('desktop/result')
    if (result.preflight) return {status: result.ready ? 'pass' : 'fail',
      explanation: 'Setup only, no model prompts. This is not live user acceptance.', evidence: ['desktop/result']}
    return {status: result.expectedProfiles?.length > 0 && result.cases?.length === result.expectedProfiles.length
      && result.cases.every((item: any, index: number) => item.profile === result.expectedProfiles[index] && item.imported && item.recalled && item.sameInstance && item.recalledAfterRestart)
      && result.homeUsedDiscovery && result.homeUsedOpening && result.liveModels && result.usage.pending === 0 && result.usage.outstanding === 0 ? 'pass' : 'fail',
      explanation: 'Real packaged renderer, live shipped Home, selected actual WSL native CLIs and bridges, old native IDs, visible imported history and independent recall across restart. Only the explicitly recorded profiles are covered; a finite case does not certify arbitrary conversations or model reliability.',
      evidence: ['desktop/result', 'desktop/seeds', 'desktop/user-journey', 'desktop/history.bundle']}
  }}],
})
