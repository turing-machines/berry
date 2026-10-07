import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {scenario} from '../scenario.ts'

type Reply = {status?: number; error?: string; body?: string}
type Operation = {enrollmentId: string; id: string; phase: string; lines: {charged: string}[]}
type Report = {contract: string; run: string; source: string; status: string; files: Record<string, string>; errors: string[];
  local: {accountId: string; enrollmentId: string; operation: Operation}; acknowledgementDropped: boolean;
  requests: {method: string; path: string; id?: string; enrollment: string; cookiePresent: boolean; status: number}[];
  providerPosts: {body: string; authorizationMatched: boolean}[];
  balances: {available: string; reserved: string; charged: string}[][];
  costs: {rows: {machineKind: string; chargedNano: string; outstandingNano: string}[]};
  remote: {errors: string[]; files: Record<string, string>; caddySha256: string; caddyVersion: string; hostProbeControl: string;
    network: {id: string}; networkDefinition: {gateway: {hostname: string; port: number}}; networkClosed: {id: string; closed: boolean};
    tenants: {accountId: string; enrollmentId: string; runtime: {runtimeId: string; volumeId: string; networkId: string};
      machine: {machineId: string}; history: string; operation: Operation; denials: {dns: boolean; probes: {name: string; connected: boolean}[]}}[];
    models: Reply; anonymous: Reply; wrongEnrollment: Reply; wrongHost: Reply; wrongTLSName: Reply; deniedRoutes: Record<string, Reply>;
    deniedMethod: Reply; upgrade: Reply; lostAcknowledgement: Reply; foreignOperation: Reply; revoked: Reply; otherOwner: Reply;
    watchdog: {contactRemaining: number; afterStop: {Running: boolean; Pid: number}; evidence: {processStopped: boolean; storageReleased: boolean; runtime: {runtimeId: string; volumeId: string}}}[];
    active: string[]; remainingContainers: string[]; retainedVolumes: {exists: boolean; mounted: boolean; loops: string}[]}}

export default scenario({id: 'cloud-gateway-egress', version: '1', boundary: 'contract', modelMode: 'none', timeoutMs: 300000, evidenceBytes: 33554432,
  description: 'Qualify one HTTPS device gateway from two ordinary isolated gVisor machines, actual account funding, lost-acknowledgement recovery and independent network fencing.',
  async run(context) {
    const {endpoint, run, source, files} = context.input
    assert.equal(typeof endpoint, 'string'); assert.match(endpoint as string, /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9-]{36}$/)
    const read = async () => {
      const response = await fetch(endpoint as string, {signal: AbortSignal.timeout(15000), redirect: 'error'})
      assert.equal(response.status, 200)
      const result = await response.json() as Report
      assert.equal(result.contract, 'berry-host-egress-fixture-v1'); assert.equal(result.run, run); assert.equal(result.source, source)
      assert.deepEqual(result.files, files)
      return result
    }
    context.defer('retain-gateway-egress', async () => {
      await context.evidence.json('gateway', await read())
      await fetch(endpoint as string, {method: 'DELETE', signal: AbortSignal.timeout(10000), redirect: 'error'})
    })
    await read()
    const accepted = await fetch(endpoint as string, {method: 'POST', signal: AbortSignal.timeout(15000), redirect: 'error'})
    assert.equal(accepted.status, 202)
    for (;;) {
      const result = await read()
      if (['complete', 'failed'].includes(result.status)) {
        for (const [i, tenant] of (result.remote?.tenants ?? []).entries()) if (tenant.history) {
          await context.evidence.save(`tenant-${i}-history.bundle`, Buffer.from(tenant.history, 'base64'), 'application/json')
        }
        break
      }
      await delay(500, undefined, {signal: context.signal})
    }
  },
  graders: [{id: 'funded-private-egress', version: '1', required: true, async assess(evidence) {
    const r = await evidence.json<Report>('gateway'), p = r.remote, tenants = p?.tenants ?? []
    const probes = ['ipv6-public', 'mapped-peer', 'metadata', 'other-host-port', 'peer', 'private', 'public']
    const first = tenants[0]?.operation
    const pass = r.status === 'complete' && !r.errors.length && p && !p.errors.length && tenants.length === 2
      && Object.keys(r.files).length === 3 && Object.entries(r.files).every(([name, hash]) => p.files[name] === hash)
      && /^[a-f0-9]{64}$/.test(p.caddySha256) && !!p.caddyVersion
      && p.hostProbeControl === 'controlled-host-listener' && p.networkDefinition.gateway.hostname === 'gateway.berry.test' && p.networkDefinition.gateway.port === 8443
      && tenants[0]!.accountId !== tenants[1]!.accountId && tenants[0]!.machine.machineId !== tenants[1]!.machine.machineId
      && tenants[0]!.runtime.runtimeId !== tenants[1]!.runtime.runtimeId && tenants[0]!.runtime.volumeId !== tenants[1]!.runtime.volumeId
      && tenants.every(t => t.runtime.networkId === p.network.id && !!t.history && t.operation.phase === 'settled'
        && t.operation.enrollmentId === t.enrollmentId && t.operation.lines[0]?.charged === '5' && !t.denials.dns
        && JSON.stringify(t.denials.probes.map(v => v.name).sort()) === JSON.stringify(probes) && t.denials.probes.every(v => !v.connected))
      && p.models.status === 200 && p.otherOwner.status === 200 && p.anonymous.status === 401 && p.wrongEnrollment.status === 401
      && p.wrongHost.status === 421 && !!p.wrongTLSName.error && Object.keys(p.deniedRoutes).length === 4
      && Object.values(p.deniedRoutes).every(v => v.status === 403) && p.deniedMethod.status === 403 && p.upgrade.status === 403
      && p.foreignOperation.status === 404 && p.revoked.status === 401 && p.lostAcknowledgement.status === 502 && r.acknowledgementDropped
      && r.requests.filter(v => v.id === first?.id && v.status === 202).length === 1
      && r.requests.every(v => !v.cookiePresent) && r.providerPosts.length === 3 && r.providerPosts.every(v => v.authorizationMatched)
      && r.local.accountId === tenants[0]!.accountId && r.local.operation.phase === 'settled' && r.local.operation.lines[0]?.charged === '5'
      && r.balances[0]?.[0]?.charged === '10' && r.balances[0]?.[0]?.available === '990' && r.balances[0]?.[0]?.reserved === '0'
      && r.balances[1]?.[0]?.charged === '5' && r.balances[1]?.[0]?.available === '995' && r.balances[1]?.[0]?.reserved === '0'
      && r.costs.rows.length === 3 && r.costs.rows.filter(v => v.machineKind === 'local').length === 1
      && r.costs.rows.filter(v => v.machineKind === 'hosted').length === 2 && r.costs.rows.every(v => v.chargedNano === '7' && v.outstandingNano === '0')
      && p.watchdog.length === 2 && p.watchdog.every((v, i) => v.contactRemaining > 0 && !v.afterStop.Running && v.afterStop.Pid === 0
        && v.evidence.processStopped && v.evidence.storageReleased && v.evidence.runtime.runtimeId === tenants[i]!.runtime.runtimeId
        && v.evidence.runtime.volumeId === tenants[i]!.runtime.volumeId)
      && !p.active.length && p.remainingContainers.length === 2 && p.remainingContainers.every(v => !v)
      && p.retainedVolumes.length === 2 && p.retainedVolumes.every(v => v.exists && !v.mounted && !v.loops)
      && p.networkClosed.closed && p.networkClosed.id === p.network.id
    return {status: pass ? 'pass' : 'fail', evidence: ['gateway', ...tenants.flatMap((t, i) => t.history ? [`tenant-${i}-history.bundle`] : [])],
      explanation: 'Two ordinary gVisor machines must reach only the explicitly configured TLS device endpoint. Real account and financial owners must enforce scope/revocation and share one account quota with a local enrollment. An admitted submission with a lost acknowledgement must recover through GET without a second supplier request. The independent host owner must fence policy loss and retain exact disks. Supplier bytes, initial enrollment/readiness and CA trust are controlled; this does not qualify live inference, customer provisioning/custody, public ingress, general Internet egress, process pressure, density or disaster recovery.'}
  }}],
})
