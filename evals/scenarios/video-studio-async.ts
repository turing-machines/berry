import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {videoStudioAsyncFixture} from '../../tests/fixtures/video-studio-async.ts'
import {Host} from '../../composition/host.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {accountService} from '../fixtures/account-service.ts'
import {CloudAccount} from '../../composition/cloud-account.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SecretVault} from '../../components/secrets/vault.ts'
import {Secrets} from '../../machine/secrets.ts'

export default scenario({id: 'video-studio-async', version: '1', boundary: 'desktop', modelMode: 'controlled', timeoutMs: 240000, evidenceBytes: 67108864,
  description: 'The authored Video Studio answers in the packaged Conversation UI while a media call is held, for both production and revision.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []}), f = await videoStudioAsyncFixture()
    context.defer('video-machine', () => f.close())
    const clock = new SystemClock(), peer = await accountService(), password = 'controlled-video-password'
    Object.assign(peer.state, {registered: true, verified: true, password, name: 'Video evaluator'})
    context.defer('account-peer', () => peer.close())
    const vault = new SecretVault('vault', join(context.directory, 'vault')), secrets = new Secrets(f.machine.state!, vault.storeIdentity)
    secrets.admit('vault', 'Evaluation Vault', vault)
    context.defer('account-vault', async () => {await vault.close()})
    const account = new CloudAccount({clock, machineId: f.machine.id, state: new ComponentAccess(f.machine, clock, 'cloud').state,
      stores: () => secrets.snapshot(), credentials: secrets.manage('Evaluation account', [{name: 'BERRY_CLOUD', destination: 'cloud:cloud'}])},
    {id: 'cloud', origin: peer.origin, secret: 'BERRY_CLOUD'})
    await account.start()
    assert.equal((await account.send({action: 'signin', email: peer.email, password}, context.signal) as {phase: string}).phase, 'connected')
    const token = randomBytes(32).toString('hex'), host = new Host(f.machine, {token, clientOrigin: desktop.origin,
      limits: {calls: 160, steps: 640, concurrency: 4, timeout: 300000}}, clock, [account], undefined, undefined, context.log)
    context.defer('video-host', () => host.close())
    await desktop.run('evals/journeys/video-studio-async.ts', {}, {url: await host.listen(), token, sameHost: true})
    await context.evidence.json('work', {media: f.media, notifications: f.notifications, reviews: f.reviews})
  },
  graders: [{id: 'chat-during-work', version: '1', required: true, async assess(evidence) {
    const ui = await evidence.json<{passes: {pending: boolean; reply: boolean; completed: boolean}[]}>('desktop/result')
    const work = await evidence.json<{media: string[]; notifications: unknown[]; reviews: number}>('work')
    return {status: ui.passes.length === 2 && ui.passes.every(pass => pass.pending && pass.reply && pass.completed)
      && work.media.join(',') === 'music,clip,clip' && work.notifications.length === 2 && work.reviews === 2 ? 'pass' : 'fail',
      explanation: 'Actual authored routines and shared Windows conversation; a question is visibly answered before the controlled media gate releases. Each worker completes once; no external inference.',
      evidence: ['desktop/result', 'desktop/pending-0.png', 'desktop/pending-1.png', 'desktop/history.bundle', 'work']}
  }}],
})
