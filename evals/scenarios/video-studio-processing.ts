import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {trajectoryGrader} from '../graders/trajectory.ts'
import {win32} from 'node:path'

export default scenario({id: 'video-studio-processing', version: '1', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 480000, evidenceBytes: 134217728,
  description: 'Windows Computer executes real FFmpeg sampling and a minute-long authored edit with controlled media generation and no user state.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/video-studio-processing.ts', {...context.input,
      runtimeHost: win32.join(win32.dirname(context.desktop!.executable), 'resources', 'runtime', 'host')})
  },
  graders: [trajectoryGrader('desktop/processing-history.bundle'), {id: 'native-processing', version: '1', required: true,
    async assess(evidence) {
      const r = await evidence.json<{seconds: number; shots: number; samples: number; bytes: number; musicCalls: number; clipCalls: number; reobservationCalls: number; platform: string; cleanup: boolean}>('desktop/result')
      return {status: r.seconds === 60 && r.shots === 10 && r.samples === 12 && r.bytes > 10000 && r.musicCalls === 1 && r.clipCalls === 10
        && r.reobservationCalls === 0 && r.platform === 'win32' && r.cleanup ? 'pass' : 'fail',
      explanation: 'Real Windows cleanup, source sampling, actual image delivery to planning, ten-shot encoding and inert re-observation passed. Generative quality is controlled, not qualified.',
      evidence: ['desktop/result', 'desktop/processing-history.bundle', 'desktop/film.mp4']}
    }}],
})
