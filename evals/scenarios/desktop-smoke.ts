import {modelDefaults} from '../../composition/model-defaults.ts'
import {trajectoryGrader} from '../graders/trajectory.ts'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {agentFixture} from '../../tests/fixtures/agent-ui.ts'
import {Host} from '../../composition/host.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {accountService} from '../fixtures/account-service.ts'
import {CloudAccount} from '../../composition/cloud-account.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SecretVault} from '../../components/secrets/vault.ts'
import {Secrets} from '../../machine/secrets.ts'
import {MachinePermissions} from '../../machine/permissions.ts'
import {address} from '../../machine/memory/value.ts'
import assert from 'node:assert/strict'
import {unexpectedConversationDiagnostics} from './desktop.ts'

export default scenario({
  id: 'desktop-isolation', version: '5', boundary: 'desktop', modelMode: 'controlled', timeoutMs: 180000, evidenceBytes: 134217728,
  description: 'Actual Windows Electron, an isolated native machine, user message, independent window and retained owner evidence.',
  async run(context) {
    const desktop = await DesktopDriver.open(context)
    const fixture = await agentFixture(join(context.directory, 'machine.sqlite'), false, context.log)
    const clock = new SystemClock(), peer = await accountService(), password = 'controlled-desktop-password'
    Object.assign(peer.state, {registered: true, verified: true, password, name: 'Desktop evaluator'})
    context.defer('account-peer', () => peer.close())
    const vault = new SecretVault('vault', join(context.directory, 'vault')), secrets = new Secrets(fixture.machine.state!, vault.storeIdentity)
    secrets.admit('vault', 'Evaluation Vault', vault)
    context.defer('account-vault', async () => {await vault.close()})
    const permissions = new MachinePermissions(fixture.machine.state!)
    await permissions.initialize([modelDefaults.generation.request])
    const account = new CloudAccount({clock, machineId: fixture.machine.id, permissions,
      namespace: 'component:' + address(['cloud', 'account']).slice(7), state: new ComponentAccess(fixture.machine, clock, 'cloud').state,
      stores: () => secrets.snapshot(), credentials: secrets.manage('Desktop evaluation', [{name: 'BERRY_CLOUD', destination: 'cloud:cloud'}])},
    {id: 'cloud', origin: peer.origin, secret: 'BERRY_CLOUD'})
    const token = randomBytes(32).toString('hex')
    const host = new Host(fixture.machine, {token, entry: fixture.entry, clientOrigin: desktop.origin,
      limits: {calls: 64, steps: 256, concurrency: 4, timeout: 120000}}, clock, [account], undefined, undefined, context.log)
    context.defer('controlled-machine', () => host.close())
    await account.start()
    const admitted = await account.send({action: 'signin', email: peer.email, password}, context.signal) as {phase: string}
    assert.equal(admitted.phase, 'connected', 'The real account owner must verify the controlled session before client access')
    await desktop.run('evals/journeys/smoke.ts', context.input, {url: await host.listen(), token})
    await context.evidence.json('provider-requests', {count: fixture.requests.length})
  },
  graders: [trajectoryGrader('desktop/history.bundle'), {id: 'desktop-path', version: '4', required: true, async assess(evidence) {
    const result = await evidence.json<{answer: string; instances: number; isolatedDraft: boolean; httpDownload: string}>('desktop/result')
    const requests = await evidence.json<{count: number}>('provider-requests')
    const diagnostics = await evidence.json<{type: string; at?: number; url?: string; method?: string; error?: string}[]>('desktop/diagnostics')
    const transitions = evidence.index.entries.filter(entry => /^desktop\/disconnect\/\d+\/\d+$/.test(entry.name)).map(entry => entry.name)
    const disconnects = await Promise.all(transitions.map(async name => ({...await evidence.json<{at: number; machineUrl: string}>(name),
      end: (await evidence.json<{at: number}>(name.replace('/disconnect/', '/disconnected/'))).at, kind: 'disconnect' as const})))
    const selection = await evidence.json<{at: number; end: number; machineUrl: string; kind: 'selection'}>('desktop/selection')
    const remaining = unexpectedConversationDiagnostics(diagnostics, [...disconnects, selection])
    // This fixture performs exactly one navigation converted into a download.
    // Preserve its Chromium cancellation; require the complete downloaded bytes.
    const expected = remaining.length <= 1 && remaining.every(item => item.type === 'requestfailed'
      && item.url === result.httpDownload && item.error === 'net::ERR_ABORTED')
    const http = await evidence.bytes('desktop/downloads/HTTP.txt'), blob = await evidence.bytes('desktop/downloads/Blob.txt')
    return {status: result.answer === 'assistant: READY' && result.instances === 1 && result.isolatedDraft && requests.count === 1
      && expected && new TextDecoder().decode(http) === 'HTTP download' && new TextDecoder().decode(blob) === 'Blob download' ? 'pass' : 'fail',
      explanation: 'One explicit user delivery, one provider call, retained instance across two windows and complete HTTP/blob exports. Cancelled GETs require the exact machine and recorded disconnect or agent-selection interval; the verified download navigation may also be cancelled.',
      evidence: ['desktop/result', 'provider-requests', 'desktop/diagnostics', 'desktop/selection', 'desktop/history.bundle', 'desktop/downloads/HTTP.txt', 'desktop/downloads/Blob.txt', ...transitions.flatMap(name => [name, name.replace('/disconnect/', '/disconnected/')])]}
  }}],
})
