import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {randomUUID, createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {scenario} from '../scenario.ts'

type Report = {errors: string[]; runtimeSha256: string; network: {id: string}; hostProbeControl: string;
  networkDefinition: {Internal: boolean; EnableIPv6: boolean};
  tenants: {accountId: string; directoryId: string; allocation: string; runtime: {runtimeId: string; volumeId: string; networkId: string};
    account: string;
    projection: {path: string; value: unknown; writeRefused: boolean}; accountMount: {Type: string; Destination: string; RW: boolean};
    machine: {machineId: string}; anonymous: number; wrongHost: number; history: string; portBindings: unknown;
    denials: {dns: {resolved: boolean}; probes: {name: string; connected: boolean}[]}}[];
  watchdog: {phase: string; contactRemaining: number; afterStop: {Running: boolean; Pid: number};
    evidence: {id: string; runtime: {runtimeId: string}; processStopped: boolean; storageReleased: boolean}}[];
  watchdogJournal: string; networkClosed: {closed: boolean; id: string}; active: string[]; remainingContainers: string[];
  retainedVolumes: {path: string; exists: boolean; mounted: boolean; loops: string}[]}

export default scenario({id: 'cloud-private-network', version: '2', boundary: 'contract', modelMode: 'none', resources: ['ssh'],
  timeoutMs: 300000, evidenceBytes: 16777216,
  description: 'Qualify exact hosted affinity without human access in two ordinary gVisor machines, read-only host projections, private network denials and independent policy-loss fencing.',
  async run(context) {
    const {image, host, identity, knownHosts, runtimeProgram, runtimeSha256, subnet} = context.input
    assert.equal(typeof image, 'string'); assert.match(image as string, /^sha256:[a-f0-9]{64}$/)
    assert.equal(typeof host, 'string'); assert.match(host as string, /^root@[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/)
    for (const path of [identity, knownHosts]) {assert.equal(typeof path, 'string'); assert.ok((path as string).startsWith('/'))}
    assert.equal(typeof runtimeProgram, 'string'); assert.ok((runtimeProgram as string).length < 100000)
    const runtime = Buffer.from(runtimeProgram as string, 'base64')
    assert.equal(createHash('sha256').update(runtime).digest('hex'), runtimeSha256)
    const fixture = await readFile(new URL('../fixtures/cloud-private-network.py', import.meta.url), 'utf8')
    const volume = await readFile(new URL('../../scripts/workspace-volume.py', import.meta.url))
    const config = Buffer.from(JSON.stringify({image, trial: randomUUID(), runtimeSha256, subnet})).toString('base64')
    const program = fixture + '\nprint(json.dumps(witness(json.loads(base64.b64decode(' + JSON.stringify(config) + ')),base64.b64decode('
      + JSON.stringify(runtimeProgram) + '),base64.b64decode(' + JSON.stringify(volume.toString('base64')) + '))))\n'
    await context.evidence.save('host-runtime.py', runtime, 'text/plain')
    const child = spawn('ssh', ['-F', '/dev/null', '-i', identity as string, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10',
      '-o', 'StrictHostKeyChecking=yes', '-o', 'UserKnownHostsFile=' + knownHosts, host as string, 'python3 -'],
    {stdio: ['pipe', 'pipe', 'pipe'], env: {PATH: process.env.PATH}, signal: context.signal})
    let output = '', diagnostic = ''
    child.stdout.on('data', bytes => {output += bytes; if (output.length > 12582912) child.kill('SIGTERM')})
    child.stderr.on('data', bytes => {diagnostic += bytes; if (diagnostic.length > 65536) child.kill('SIGTERM')})
    child.stdin.on('error', () => {})
    const exit = new Promise<number | null>((resolve, reject) => {child.once('exit', resolve); child.once('error', reject)})
    context.defer('retain-private-network', async () => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); await exit.catch(() => {});
      await context.evidence.text('remote-output', output); await context.evidence.text('remote-diagnostic', diagnostic)})
    child.stdin.end(program)
    assert.equal(await exit, 0)
    const report = JSON.parse(output) as Report
    assert.equal(report.runtimeSha256, runtimeSha256)
    await context.evidence.json('network', report)
    for (const [i, tenant] of report.tenants.entries()) if (tenant.history) {
      await context.evidence.save(`tenant-${i}-history.bundle`, Buffer.from(tenant.history, 'base64'), 'application/json')
      if (tenant.account) await context.evidence.save(`tenant-${i}-account.json`, Buffer.from(tenant.account, 'base64'), 'application/json')
    }
  },
  graders: [{id: 'isolated-network-and-fencing', version: '2', required: true, async assess(evidence) {
    const r = await evidence.json<Report>('network'), tenants = r.tenants ?? []
    const names = ['gateway', 'ipv6-public', 'mapped-peer', 'metadata', 'peer', 'private', 'public']
    const affinity = (tenant: Report['tenants'][number]) => {
      const expected = {contract: 'berry-hosted-account-v1', origin: 'https://account.berry.test', accountId: tenant.accountId, machineId: tenant.directoryId}
      let account
      try {account = JSON.parse(Buffer.from(tenant.account, 'base64').toString('utf8')); assert.deepEqual(tenant.projection.value, expected); assert.deepEqual(account.hosted, expected)} catch {return false}
      return account.contract === 'berry-cloud-account-v1' && account.origin === expected.origin
        && account.accountId === tenant.accountId && account.machineId === tenant.machine.machineId
        && tenant.machine.machineId !== tenant.directoryId && account.phase === 'signed-out' && account.access === null
        && tenant.projection.path === '/run/berry/cloud-account.json' && tenant.projection.writeRefused
        && tenant.accountMount.Type === 'bind' && tenant.accountMount.Destination === tenant.projection.path && tenant.accountMount.RW === false
    }
    const pass = !r.errors.length && tenants.length === 2 && r.hostProbeControl === 'controlled-host-listener'
      && r.networkDefinition.Internal && !r.networkDefinition.EnableIPv6
      && tenants[0]!.accountId !== tenants[1]!.accountId && tenants[0]!.machine.machineId !== tenants[1]!.machine.machineId
      && tenants[0]!.runtime.runtimeId !== tenants[1]!.runtime.runtimeId && tenants[0]!.runtime.volumeId !== tenants[1]!.runtime.volumeId
      && tenants.every(t => affinity(t) && t.runtime.networkId === r.network.id && t.anonymous === 401 && t.wrongHost === 403 && !!t.history
        && (!t.portBindings || !Object.keys(t.portBindings).length) && t.denials.dns.resolved === false
        && JSON.stringify(t.denials.probes.map(p => p.name).sort()) === JSON.stringify(names)
        && t.denials.probes.every(p => p.connected === false))
      && r.watchdog?.length === 2 && r.watchdog.every((w, i) => w.phase === 'closed' && w.contactRemaining > 0
        && w.evidence.runtime.runtimeId === tenants[i]!.runtime.runtimeId && w.evidence.processStopped && w.evidence.storageReleased
        && !w.afterStop.Running && w.afterStop.Pid === 0 && r.watchdogJournal.includes(w.evidence.id))
      && r.networkClosed.closed && r.networkClosed.id === r.network.id && !r.active.length
      && r.remainingContainers.length === 2 && r.remainingContainers.every(v => !v)
      && r.retainedVolumes.length === 2 && r.retainedVolumes.every(v => v.exists && !v.mounted && !v.loops)
    return {status: pass ? 'pass' : 'fail', evidence: ['network', 'host-runtime.py', 'remote-output', 'remote-diagnostic', ...tenants.flatMap((t, i) => t.account ? [`tenant-${i}-account.json`] : [])],
      explanation: 'Two ordinary machines must consume the exact hosted origin/account/directory identity from a host-owned read-only file without granting a human session. Internal machine identities stay distinct. They must admit only the canonical authenticated host path, deny every selected network probe and stop through the independent owner after policy loss while contact is still live. Accounts and launches are controlled fixture inputs; no account upstream exists. This sample does not qualify actual human login/enrollment through hosted egress, hostile packet resistance, public edge/client opening, Fleet transport integration, ongoing API health or resident density.'}
  }}],
})
