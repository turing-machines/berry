import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {trajectoryGrader} from '../graders/trajectory.ts'
import {accountService} from '../fixtures/account-service.ts'
import {agentFixture} from '../../tests/fixtures/agent-ui.ts'
import {Host} from '../../composition/host.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {CloudAccount} from '../../composition/cloud-account.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SecretVault} from '../../components/secrets/vault.ts'
import {Secrets} from '../../machine/secrets.ts'

export default scenario({id: 'client-attachments', version: '1', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: 360000, evidenceBytes: 67108864,
  description: 'The packaged composer retains a 100 MiB video, restores its draft, sends a compact file reference and previews/downloads the original bytes.',
  async run(context) {
    const movie=context.input.movie ?? readFileSync(new URL('../../tests/fixtures/attachment.mp4',import.meta.url)).toString('base64')
    assert.equal(typeof movie, 'string', 'Supply a small valid MP4 as base64; the journey pads a legal free atom to exactly 100 MiB')
    const desktop = await DesktopDriver.open(context, {credentials: []})
    const f = await agentFixture(join(context.directory, 'machine.sqlite'))
    context.defer('attachment-machine', () => f.machine.close())
    const peer = await accountService(), clock = new SystemClock()
    context.defer('account-peer', () => peer.close())
    Object.assign(peer.state, {registered: true, verified: true, password: 'controlled-attachment-password', name: 'Attachment evaluator'})
    const vault = new SecretVault('vault', join(context.directory, 'vault')), secrets = new Secrets(f.machine.state!, vault.storeIdentity)
    secrets.admit('vault', 'Attachment evaluation vault', vault)
    context.defer('vault', async () => {await vault.close()})
    const access = new ComponentAccess(f.machine, clock, 'attachment-account')
    const account = new CloudAccount({clock, machineId: f.machine.id, state: access.state, content: access.content,
      stores: () => secrets.snapshot(), credentials: secrets.manage('Attachment account', [{name: 'ATTACHMENT_ACCOUNT', destination: 'cloud:attachment-account'}])},
    {id: 'attachment-account', origin: peer.origin, secret: 'ATTACHMENT_ACCOUNT'})
    context.defer('account', () => account.close())
    await account.start()
    await account.send({action: 'signin', email: peer.email, password: peer.state.password}, context.signal)
    const token = randomBytes(32).toString('hex')
    const host = new Host(f.machine, {token, clientOrigin: desktop.origin, entry: f.entry,
      limits: {calls: 16, steps: 64, concurrency: 2, timeout: 360000}}, clock, [account], undefined, undefined, context.log)
    context.defer('attachment-host', () => host.close())
    await desktop.run('evals/journeys/client-attachments.ts', {movie}, {url: await host.listen(), token})
    assert.equal(f.requests.length, 1)
    const projected = JSON.stringify(f.requests[0])
    assert.ok(projected.length < 20000, 'Provider input must contain a bounded descriptor, never a whole video')
    assert.match(projected, /not a recognition result/)
    await context.evidence.json('provider', {requests: f.requests.length, bytes: Buffer.byteLength(projected), retainedReference: /sha256:/.test(projected)})
  },
  graders: [trajectoryGrader('desktop/history.bundle'), {id: 'large-attachment', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{bytes: number; uploads: number; restored: boolean; played: boolean; equal: boolean; refused: boolean}>('desktop/result')
    const provider = await evidence.json<{requests: number; bytes: number; retainedReference: boolean}>('provider')
    return {status: result.bytes === 104857600 && result.uploads === 1 && result.restored && result.played && result.equal && result.refused
      && provider.requests === 1 && provider.bytes < 20000 && provider.retainedReference ? 'pass' : 'fail',
    explanation: 'One bounded binary upload survives draft reload and compact message admission; playback/download preserve bytes, while oversized and cumulative selections are refused.',
    evidence: ['desktop/result', 'desktop/attachment.png', 'desktop/history.bundle', 'provider']}
  }}],
})
