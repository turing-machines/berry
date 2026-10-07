import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {scenario} from '../scenario.ts'

type Reply = {status?: number; error?: string; body?: string; logout?: string}
type Operation = {enrollmentId: string; id: string; phase: string; lines: {charged: string}[]}
type Report = {contract: string; run: string; source: string; status: string; files: Record<string, string>; errors: string[];
  local: {accountId: string; enrollmentId: string; operation: Operation}; acknowledgementDropped: boolean;
  enrollmentAcknowledgementDropped: boolean; credentialsInHistory: boolean; localAfterLogout: number;
  enrollmentAttempts: {id: string; machineId: string; status: number; sameProposal: boolean}[];
  enrollments: {id: string; machineId: string; accountId: string; sessionBound: boolean; revision: string}[][];
  requests: {method: string; path: string; id?: string; enrollment: string; cookiePresent: boolean; status: number;
    clientAddress: string; forwarded: string | null; claimedClient: string | null; claimedRealIP: string | null}[];
  providerPosts: {body: string; authorizationMatched: boolean}[];
  balances: {available: string; reserved: string; charged: string}[][];
  costs: {rows: {machineKind: string; chargedNano: string; outstandingNano: string}[]};
  remote: {errors: string[]; files: Record<string, string>; caddySha256: string; caddyVersion: string; hostProbeControl: string;
    network: {id: string}; networkDefinition: {gateway: {hostname: string; port: number}}; networkClosed: {id: string; closed: boolean};
    tenants: {accountId: string; directoryId: string; enrollmentId: string; runtime: {runtimeId: string; volumeId: string; networkId: string};
      before: string; wrongAccount?: string; firstSignIn: string; connected: string;
      machine: {machineId: string}; history: string; operation: Operation; denials: {dns: boolean; probes: {name: string; connected: boolean}[]}}[];
    defaultAccount: Reply; unknownProfileAccount: Reply; deviceAsHuman: Reply; humanAsDevice: Reply; foreignMachine: Reply; wrongOrigin: Reply;
    models: Reply; anonymous: Reply; wrongEnrollment: Reply; wrongHost: Reply; wrongTLSName: Reply; deniedRoutes: Record<string, Reply>;
    deniedMethod: Reply; upgrade: Reply; lostAcknowledgement: Reply; foreignOperation: Reply; revoked: Reply; otherOwner: Reply;
    watchdog: {contactRemaining: number; afterStop: {Running: boolean; Pid: number}; evidence: {processStopped: boolean; storageReleased: boolean; runtime: {runtimeId: string; volumeId: string}}}[];
    active: string[]; remainingContainers: string[]; retainedVolumes: {exists: boolean; mounted: boolean; loops: string}[]}}

export default scenario({id: 'cloud-gateway-egress', version: '2', boundary: 'contract', modelMode: 'none', timeoutMs: 300000, evidenceBytes: 33554432,
  description: 'Qualify explicit account egress, ordinary hosted sign-in and Secrets custody, exact enrollment recovery, session-bound funding and independent network fencing.',
  async run(context) {
    const {endpoint, run, source, files} = context.input
    assert.equal(typeof endpoint, 'string'); assert.match(endpoint as string, /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9-]{36}$/)
    const read = async () => {
      const response = await fetch(endpoint as string, {signal: AbortSignal.timeout(15000), redirect: 'error'})
      assert.equal(response.status, 200)
      const result = await response.json() as Report
      assert.equal(result.contract, 'berry-host-egress-fixture-v2'); assert.equal(result.run, run); assert.equal(result.source, source)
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
        for (const [i, tenant] of (result.remote?.tenants ?? []).entries()) {
          for (const name of ['before', 'wrongAccount', 'firstSignIn', 'connected'] as const) if (tenant[name]) {
            await context.evidence.save(`tenant-${i}-${name}.json`, Buffer.from(tenant[name]!, 'base64'), 'application/json')
          }
        }
        if (result.remote?.revoked?.logout) await context.evidence.save('logout.json', Buffer.from(result.remote.revoked.logout, 'base64'), 'application/json')
        break
      }
      await delay(500, undefined, {signal: context.signal})
    }
  },
  graders: [{id: 'funded-private-egress', version: '2', required: true, async assess(evidence) {
    const r = await evidence.json<Report>('gateway'), p = r.remote, tenants = p?.tenants ?? []
    const probes = ['ipv6-public', 'mapped-peer', 'metadata', 'other-host-port', 'peer', 'private', 'public']
    const first = tenants[0]?.operation
    const view = (encoded?: string) => JSON.parse(Buffer.from(encoded ?? '', 'base64').toString('utf8'))
    let accounts = false
    try {
      const wrong = view(tenants[0]?.wrongAccount), pending = view(tenants[0]?.firstSignIn), logout = view(p.revoked.logout)
      accounts = wrong.feedback === 'error' && wrong.access === null && wrong.accountId === tenants[0]!.accountId
        && pending.phase === 'pending' && pending.feedback === 'error'
        && logout.phase === 'signed-out' && logout.access === null
        && tenants.every((t, i) => {
          const before = view(t.before), connected = view(t.connected), enrollments = r.enrollments[i]?.filter(e => e.machineId === t.directoryId)
          const expected = {contract: 'berry-hosted-account-v1', origin: 'https://gateway.berry.test:8443', accountId: t.accountId, machineId: t.directoryId}
          assert.deepEqual(before.hosted, expected); assert.deepEqual(connected.hosted, expected)
          return before.phase === 'signed-out' && before.access === null && connected.phase === 'connected' && connected.feedback === 'success'
            && connected.access?.until > 0 && connected.machineId === t.machine.machineId && connected.machineId !== t.directoryId
            && connected.enrollmentId === t.enrollmentId && enrollments?.length === 1 && enrollments[0]!.id === t.enrollmentId
            && enrollments[0]!.accountId === t.accountId && enrollments[0]!.sessionBound && enrollments[0]!.revision === '1'
        })
    } catch {accounts = false}
    const pass = r.status === 'complete' && !r.errors.length && p && !p.errors.length && tenants.length === 2
      && accounts && r.enrollmentAcknowledgementDropped && r.credentialsInHistory === false && r.localAfterLogout === 200
      && r.enrollmentAttempts.length === 3 && r.enrollmentAttempts.every(a => a.status === 200 && a.sameProposal)
      && r.enrollmentAttempts.filter(a => a.machineId === tenants[0]!.directoryId && a.id === tenants[0]!.enrollmentId).length === 2
      && p.defaultAccount.status === 403 && p.unknownProfileAccount.status === 403
      && p.deviceAsHuman.status === 401 && p.humanAsDevice.status === 401 && p.foreignMachine.status === 404 && p.wrongOrigin.status === 403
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
      && r.requests.every(v => !v.cookiePresent && v.forwarded === null && v.claimedClient === null && v.claimedRealIP === null
        && /^10\.[0-9]+\.[0-9]+\.[0-9]+$/.test(v.clientAddress))
      && r.providerPosts.length === 3 && r.providerPosts.every(v => v.authorizationMatched)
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
      explanation: 'Two ordinary gVisor machines must sign in only to their projected accounts through an explicitly enabled TLS profile and retain their own session-bound enrollments in Vault. Unknown enrollment acknowledgement must resume the exact proposal. Device and human authority remain distinct; logout must revoke the original credential without ending another machine session or rewriting costs. Lost model acknowledgement recovers through GET without another supplier request. Independent policy-loss fencing retains both disks. Email delivery, CA trust, placement, Vault-only assembly and supplier bytes are controlled; public ingress/client opening, production Assistant, live model quality, hostile packet resistance, density and disaster recovery remain unqualified.'}
  }}],
})
