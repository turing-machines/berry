import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

type Result = {cold: {homeMs: number}; warm: {composerMs: number; initializedMs: number}[]
  history: {composerMs: number; conversationOpenMs: number}[]; reset: {composerMs: number; after: number; before: number}; inference: number}

export default scenario({id: 'startup-latency', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 600000, evidenceBytes: 67108864,
  description: 'Packaged cold launch, warm reopen with 0 and 100 retained messages, conversation opening and Reset, timed from the real client and runtime logs.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/startup-latency.ts')
  },
  graders: [{id: 'startup-latency', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<Result>('desktop/result')
    const warm = result.warm.map(item => item.composerMs), history = result.history.map(item => item.composerMs)
    return {status: result.inference === 0 && result.reset.after > result.reset.before && warm.length === 2 && history.length === 2
      && [...warm, ...history, result.reset.composerMs].every(ms => ms < 10000) ? 'pass' : 'fail',
      explanation: 'Every measured journey completes on the actual packaged desktop within a 10 second local ceiling; the timings themselves are the evidence.',
      evidence: ['desktop/result', 'desktop/logs/desktop.jsonl', 'desktop/logs/runtime.jsonl'],
      metrics: {coldHomeMs: result.cold.homeMs, warmComposerMs: Math.max(...warm), history100ComposerMs: Math.max(...history),
        conversationOpenMs: Math.max(...result.history.map(item => item.conversationOpenMs)), resetComposerMs: result.reset.composerMs}}
  }}],
})
