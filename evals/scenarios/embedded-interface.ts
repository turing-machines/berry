import {randomBytes} from 'node:crypto'
import {createServer} from 'node:http'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {agentFixture} from '../../tests/fixtures/agent-ui.ts'
import {Host} from '../../composition/host.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import assert from 'node:assert/strict'
import {accountService} from '../fixtures/account-service.ts'
import {CloudAccount} from '../../composition/cloud-account.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SecretVault} from '../../components/secrets/vault.ts'
import {Secrets} from '../../machine/secrets.ts'

export default scenario({
  id: 'embedded-interface', version: '2', boundary: 'desktop', modelMode: 'controlled', timeoutMs: 180000, evidenceBytes: 67108864,
  description: 'Actual Windows ServicePane reports native frame refusal and recovers after the server permits cross-origin embedding; CSP stays enforced.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []})
    let allowed = false
    const site = createServer((_request, response) => {
      response.setHeader('Content-Type', 'text/html; charset=utf-8')
      response.setHeader('Content-Security-Policy', allowed ? `frame-ancestors ${desktop.origin}` : "frame-ancestors 'self'")
      response.end('<!doctype html><html><body><h1>Embedded application ready</h1></body></html>')
    })
    await new Promise<void>(resolve => site.listen(0, '127.0.0.1', resolve))
    context.defer('site', () => new Promise<void>(resolve => {site.closeAllConnections(); site.close(() => resolve())}))
    const url = `http://127.0.0.1:${(site.address() as {port: number}).port}/`
    const fixture = await agentFixture(join(context.directory, 'machine.sqlite'))
    const clock = new SystemClock(), peer = await accountService()
    Object.assign(peer.state, {registered: true, verified: true, password: 'controlled-embedding-password', name: 'Embedding evaluator'})
    context.defer('account-peer', () => peer.close())
    const vault = new SecretVault('vault', join(context.directory, 'vault')), secrets = new Secrets(fixture.machine.state!, vault.storeIdentity)
    secrets.admit('vault', 'Isolated embedding vault', vault)
    context.defer('account-vault', async () => {await vault.close()})
    const access = new ComponentAccess(fixture.machine, clock, 'embedding-account')
    const account = new CloudAccount({clock, machineId: fixture.machine.id, state: access.state, content: access.content,
      stores: () => secrets.snapshot(), credentials: secrets.manage('Embedding account', [{name: 'EMBEDDING_ACCOUNT', destination: 'cloud:embedding-account'}])},
    {id: 'embedding-account', origin: peer.origin, secret: 'EMBEDDING_ACCOUNT'})
    context.defer('account', () => account.close())
    const token = randomBytes(32).toString('hex')
    const host = new Host(fixture.machine, {token, entry: fixture.entry, clientOrigin: desktop.origin,
      limits: {calls: 16, steps: 64, concurrency: 2, timeout: 120000}}, clock, [account, {name: 'services',
        read: async () => ({items: [{id: 'service:frame-witness', name: 'Embedding witness', driver: 'process', desired: 'running', status: 'running', observation: {presentation: 'web/1', url}}]}),
        send: async () => {allowed = true; return {allowed}},
        async *subscribe(signal) {
          yield await this.read(signal)
          if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), {once: true}))
        },
      }], undefined, undefined, context.log)
    context.defer('host', () => host.close())
    await account.start()
    const admitted = await account.send({action: 'signin', email: peer.email, password: peer.state.password}, context.signal) as {phase: string}
    assert.equal(admitted.phase, 'connected', 'The real account owner must verify the isolated session')
    await desktop.run('evals/journeys/embedded-interface.ts', {url}, {url: await host.listen(), token, sameHost: true})
    assert.equal(fixture.requests.length, 0, 'Embedding recovery must not start inference')
    await context.evidence.json('provider-requests', {count: fixture.requests.length})
  },
  graders: [{id: 'frame-refusal-and-recovery', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<{blocked: string; recovered: boolean}>('desktop/embedded-interface')
    const requests = await evidence.json<{count: number}>('provider-requests')
    return {status: result.blocked.includes('could not open') && result.recovered && requests.count === 0 ? 'pass' : 'fail',
      explanation: 'Native blocked embedding is visible in ServicePane; retry after correcting the exact server policy displays the real application.',
      evidence: ['desktop/embedded-interface', 'desktop/embedded-blocked.png', 'desktop/embedded-recovered.png', 'provider-requests']}
  }}],
})
