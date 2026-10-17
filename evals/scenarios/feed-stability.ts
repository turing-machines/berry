import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

type Glide = {steps: number; against: number; travelled: number; first: number; last: number}

export default scenario({id: 'feed-stability', version: '1', boundary: 'desktop', modelMode: 'none', timeoutMs: 240000, evidenceBytes: 33554432,
  description: 'Packaged conversation feed under touchpad-like scrolling: slowly up from the end while answers arrive, slowly up over an embedded diagram, and still after a long jump into history.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/feed-stability.ts')
  },
  graders: [{id: 'stability', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{overDiagram: Glide & {relayed: number}; fromEnd: Glide & {settled: number}; still: {thumbTravel: number; anchorDrift: number}}>('desktop/result')
    // Each step is 12 px: most of the gesture reaches the page.
    const moved = (glide: Glide) => glide.travelled >= glide.steps * 12 * 0.75
    return {status: result.fromEnd.against === 0 && moved(result.fromEnd) && Math.abs(result.fromEnd.settled - result.fromEnd.last) <= 2
      && result.overDiagram.against === 0 && moved(result.overDiagram)
      && result.still.thumbTravel <= 2 && result.still.anchorDrift <= 2 ? 'pass' : 'fail',
      explanation: 'Every small upward step over an embedded diagram and from the end while answers keep arriving below moves the page up, never back toward the end once the reader has left it, and at least three quarters of the gesture reaches the page; the reader stays where they stopped. With no input after a long jump, the scrollbar thumb and the first visible message stay within 2 px.',
      evidence: ['desktop/result', 'desktop/glide-diagram', 'desktop/glide-end']}
  }}],
})
