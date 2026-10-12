import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {trajectoryGrader} from '../graders/trajectory.ts'
import {accountService} from '../fixtures/account-service.ts'
import {videoStudioFixture} from '../../tests/fixtures/video-studio.ts'
import {Host} from '../../composition/host.ts'
import {SystemClock} from '../../adapters/clock/system.ts'

export default scenario({id: 'video-studio-client', version: '4', boundary: 'desktop', modelMode: 'controlled', timeoutMs: 240000, evidenceBytes: 134217728,
  description: 'The authored Video Studio opens in the standard conversation, then attaches retained film playback, source scenes and versions without paid media work.',
  async run(context) {
    const input = context.input as {film: string; clip: string; music?: string; image?: string}
    assert.ok(input.film && input.clip, 'Supply explicit retained trial MP4 paths')
    const desktop = await DesktopDriver.open(context, {credentials: []}), peer = await accountService(), password = 'controlled-video-password'
    Object.assign(peer.state, {registered: true, verified: true, password, name: 'Video evaluator'})
    context.defer('account-peer', () => peer.close())
    const f = await videoStudioFixture(context.directory, input, peer.origin)
    context.defer('video-fixture', () => f.close())
    const admitted = await f.channel('account').send({action: 'signin', email: peer.email, password}, context.signal) as {phase: string}
    assert.equal(admitted.phase, 'connected')
    const token = randomBytes(32).toString('hex'), host = new Host(f.owner.machine, {token, clientOrigin: desktop.origin,
      limits: {calls: 160, steps: 640, concurrency: 4, timeout: 300000}}, new SystemClock(), f.owner.host.channels(f.owner.machine), undefined, undefined, context.log)
    context.defer('video-host', () => host.close())
    // This explicit evaluator connection is on the same physical Windows/WSL host.
    await desktop.run('evals/journeys/video-studio.ts', {partial: !!input.music, request: f.request}, {url: await host.listen(), token, sameHost: true})
    await context.evidence.json('requests', {count: f.requests.length})
    await context.evidence.json('services', await f.channel('services').read(context.signal))
  },
  graders: [trajectoryGrader('desktop/history.bundle'), {id: 'conversation-playback', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{conversation: boolean; duration: number; sourceDuration: number; versionDuration: number; playback: boolean; restored: boolean; partial?: boolean; audio?: boolean; image?: boolean}>('desktop/result')
    const theme = await evidence.json<{liveSystemChange: boolean}>('desktop/theme')
    const requests = await evidence.json<{count: number}>('requests')
    const services = await evidence.json<{items: unknown[]}>('services')
    return {status: theme.liveSystemChange && result.conversation && result.playback && result.restored && (result.partial ? result.audio && result.image : result.duration === 36 && result.sourceDuration === 6
      && result.versionDuration === 6) && requests.count === (result.partial ? 3 : 2) && services.items.length === 0 ? 'pass' : 'fail',
      explanation: 'The declared interface opens before chatting, decodes scoped retained media and restores its saved view through UI State, without a viewer service or paid media work.',
      evidence: ['desktop/result', 'desktop/studio.png', 'desktop/history.bundle', 'requests', 'services']}
  }}],
})
