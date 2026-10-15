import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

type Result = {seed: {records: number}; launches: {composerMs: number; initializedMs: number; conversationOpenMs: number; switchOpenMs: number}[]
  reset: {composerMs: number; initializedMs: number; after: number; before: number}; inference: number}

export default scenario({id: 'history-scale', version: '2', boundary: 'desktop', modelMode: 'none', timeoutMs: 900000, evidenceBytes: 134217728,
  description: 'Packaged reopening, long conversation opening and Reset of a machine with ten thousand History records, timed from the real client and runtime logs.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/history-scale.ts')
  },
  graders: [{id: 'history-scale', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<Result>('desktop/result')
    const composer = result.launches.map(item => item.composerMs), opened = result.launches.flatMap(item => [item.conversationOpenMs, item.switchOpenMs])
    return {status: result.inference === 0 && result.seed.records >= 10000 && result.launches.length === 2 && result.reset.after > result.reset.before
      && [...composer, ...opened, result.reset.composerMs].every(ms => ms < 15000) ? 'pass' : 'fail',
      explanation: 'With ten thousand records, each reopening restores every seeded conversation without new work, the long conversation opens to its newest answer, and Reset returns a usable composer, each within a 15 second local ceiling; the timings themselves are the evidence.',
      evidence: ['desktop/result', 'desktop/logs/desktop.jsonl', 'desktop/logs/runtime.jsonl'],
      metrics: {records: result.seed.records, composerMs: Math.max(...composer), initializedMs: Math.max(...result.launches.map(item => item.initializedMs)),
        conversationOpenMs: Math.max(...opened), switchOpenMs: Math.max(...result.launches.map(item => item.switchOpenMs)), resetComposerMs: result.reset.composerMs, resetInitializedMs: result.reset.initializedMs}}
  }}],
})
