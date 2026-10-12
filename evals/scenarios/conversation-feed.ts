import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'conversation-feed', version: '5', boundary: 'desktop', modelMode: 'none', timeoutMs: 240000, evidenceBytes: 33554432,
  description: 'Packaged feed: every-frame opening and bookmark restoration, user reading, resize, paging, Home switches and asynchronous diagrams.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    await desktop.run('evals/journeys/chat-feed.ts')
  },
  graders: [{id: 'conversation-feed', version: '3', required: true, async assess(evidence) {
    const result = await evidence.json<Record<string, boolean | number>>('desktop/result')
    const checks = ['opening', 'frameStableRestoration', 'reading', 'explicitSend', 'resizing', 'pagination', 'streaming', 'readerReflow', 'readingIntent', 'precisionWheel', 'dynamicDiagrams', 'themedFrames', 'entryLayout']
    return {status: checks.every(key => result[key] === true) && Number(result.rows) < 100 ? 'pass' : 'fail',
      explanation: 'Controlled real Chromium/Electron geometry, without paid inference. Every painted restoration frame is checked, not only the final scroll offset.',
      evidence: ['desktop/result', 'desktop/opening-frames', 'desktop/restore-frames-0', 'desktop/restore-frames-1', 'desktop/restore-frames-2', 'desktop/restore-frames-3', 'desktop/reading-intent', 'desktop/precision-wheel', 'desktop/feed.png']}
  }}],
})
