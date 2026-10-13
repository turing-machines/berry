import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {hostedAccountPeer} from '../fixtures/hosted-account.ts'
import {agentFixture} from '../../tests/fixtures/agent-ui.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {Host} from '../../composition/host.ts'
import {CloudAccount} from '../../composition/cloud-account.ts'
import {ComponentAccess} from '../../composition/component-access.ts'
import {SecretVault} from '../../components/secrets/vault.ts'
import {Secrets} from '../../machine/secrets.ts'

export default scenario({
  id: 'hosted-client', version: '1', boundary: 'desktop', modelMode: 'controlled', timeoutMs: 240_000, evidenceBytes: 134217728,
  description: 'Packaged shared client opens a hosted mount with independent account custody, renews access and retains separate machine drafts.',
  async run(context) {
    const desktop = await DesktopDriver.open(context, {credentials: []}), peer = await hostedAccountPeer({unavailableFirstRenewal: true}), clock = new SystemClock()
    context.defer('hosted-account-peer', () => peer.close())
    const owners = []
    for (const name of ['local', 'hosted']) {
      const f = await agentFixture(join(context.directory, name + '.sqlite'))
      const vault = new SecretVault('vault', join(context.directory, name + '-vault')), secrets = new Secrets(f.machine.state!, vault.storeIdentity)
      secrets.admit('vault', 'Evaluation Vault', vault)
      context.defer(name + '-vault', async () => {vault.close()})
      const account = new CloudAccount({clock, machineId: f.machine.id, state: new ComponentAccess(f.machine, clock, 'cloud').state,
        stores: () => secrets.snapshot(), credentials: secrets.manage('Evaluation account', [{name: 'BERRY_CLOUD', destination: 'cloud:cloud'}])},
      {id: 'cloud', origin: peer.origin, secret: 'BERRY_CLOUD', ...(name === 'hosted' ? {hosted: {
        contract: 'berry-hosted-account-v1', origin: peer.origin, accountId: peer.accountId, machineId: peer.machineId}} : {})})
      await account.start()
      const token = randomBytes(32).toString('hex'), host = new Host(f.machine, {token, entry: f.entry, clientOrigin: desktop.origin,
        limits: {calls: 64, steps: 256, concurrency: 4, timeout: 120000}}, clock, [account], undefined, undefined, context.log)
      context.defer(name + '-machine', () => host.close())
      const connection = {url: await host.listen(), token}
      if (name === 'local') assert.equal((await account.send({action: 'signin', email: peer.email, password: peer.password}, context.signal) as {phase: string}).phase, 'connected')
      else peer.mount(connection)
      owners.push({f, account, vault, connection})
    }
    await desktop.run('evals/journeys/hosted-client.ts', {email: peer.email}, owners[0]!.connection)
    const local = JSON.parse((await owners[0]!.vault.read('BERRY_CLOUD'))!.value), hosted = JSON.parse((await owners[1]!.vault.read('BERRY_CLOUD'))!.value)
    assert.notEqual(local.session, hosted.session)
    await context.evidence.json('owners', {differentRuntimeIdentities: owners[0]!.f.machine.id !== owners[1]!.f.machine.id,
      independentSessions: local.session !== hosted.session, ...peer.observations, requests: owners.map(owner => owner.f.requests.length)})
  },
  graders: [{id: 'hosted-client-owners', version: '1', required: true, async assess(evidence) {
    const owners = await evidence.json<{differentRuntimeIdentities: boolean; independentSessions: boolean; signins: number; logouts: number[];
      unavailableRenewals: number; issuances: {session: number}[]; errors: string[]; requests: number[]}>('owners')
    const ui = await evidence.json<{localDraft: boolean; hostedDraft: boolean; independentLogout: boolean}>('desktop/result')
    return {status: owners.differentRuntimeIdentities && owners.independentSessions && owners.signins === 3 && owners.logouts.length === 1
      && owners.logouts[0] === 1 && owners.issuances.length >= 4 && owners.issuances[0]!.session === 1 && owners.issuances[1]!.session === 2
      && owners.issuances[2]!.session === 2 && owners.errors.length === 0 && owners.requests[0] === 1 && owners.requests[1] === 2
      && owners.unavailableRenewals === 1 && ui.localDraft && ui.hostedDraft && ui.independentLogout ? 'pass' : 'fail',
    explanation: 'Actual shared Electron UI and two machine owners, with controlled account/ingress responses; no real Auth, Fleet, gVisor or WAN claim.', evidence: ['owners', 'desktop/result']}
  }}],
})
