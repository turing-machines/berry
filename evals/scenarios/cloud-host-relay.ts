import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {scenario} from '../scenario.ts'

type Report = {contract: string; run: string; source: string; runtimeSha256: string; volumeSha256: string; status: string; errors: string[];
  publicIngress: {origin: string; port: number; configurationSha256: string} | null;
  ingressRequests: {method: string; path: string; privateHeaders: boolean; closedAt?: number}[];
  publicAdmission?: {name: string; status: number; cors: string | null}[];
  publicCancellation?: {cancelledAt: number; edgeClosedAt: number; path: string};
  creations: {request: {id: string; profileRevision: string}; accountId: string; statuses: number[]; firstAcknowledgementRead: boolean;
    replayed: {id: string; accountId: string; desired: string}; rows: {id: string; creation_profile: string; desired: string; storage_mib: number}[]; freePeriods: number}[];
  publications: {id: string; runtimeId: string; endpoint: string; authenticatedHost: boolean}[];
  files: Record<string, string>; node: {sha256: string; bytes: number; version: string};
  services: {units: {name: string; databaseCredentialPresent: boolean}[]};
  tenants: {accountId: string; machineId: string; assignment: {id: string; endpoint: string}; preparation: {runtimeId: string; volumeId: string; networkId: string};
    custody: {stores: {available: boolean; writable: boolean}[]; entries: unknown[]};
    original: {machineId: string}; throughRelay: {machineId: string}; throughEdge: {machineId: string}; history: string}[];
  crossAccountStatus: number; edgeCrossAccountStatus: number; edgeRevokedSessionStatus: number; healthyAfterSixSeconds: boolean; revokedAt: number; revokedSessionStatus: number; otherOwnerStillConnected: boolean;
  coordinatorLostAt: number; coordinatorStopped: {unit: string; pid: number; signal: string; stopPreventsRestart: boolean; restarts: number};
  controlLostAt: number; streams: {machineId: string; openedAt: number; closedAt: number; messages: number; bytes: number; content: string}[];
  lostReceipt: {root: string; value: string; retainedValue: string; publicIngress: boolean; submittedRequests: number; acknowledgementRead: boolean};
  releases: {id: string; phase: string; evidence: {id: string; runtime: {runtimeId: string; volumeId: string; networkId: string}; processStopped: boolean; storageReleased: boolean}; afterStop: {Running: boolean; Pid: number}}[];
  heldUntilReconciliation: string[]; remainingAllocations: string[]; journals: Record<string, string>;
  network: {id: string}; networkClosed: {id: string; closed: boolean}; final: {active: string[]; containers: string[]; volumes: {retained: boolean; mounted: boolean; loops: string[]}[]}}

export default scenario({id: 'cloud-host-relay', version: '4', boundary: 'contract', modelMode: 'none', timeoutMs: 300000, evidenceBytes: 33554432,
  description: 'Qualify customer creation on Free, a remote private relay and two ordinary gVisor machines against actual isolated Fleet sessions, retaining SSE revocation, control-loss fencing and exact cleanup evidence.',
  async run(context) {
    const {endpoint, run, source, runtimeSha256, volumeSha256, publicIngress} = context.input
    await context.evidence.json('transport', {publicIngress: publicIngress ?? null})
    assert.equal(typeof endpoint, 'string'); assert.match(endpoint as string, /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9-]{36}$/)
    const read = async () => {
      const response = await fetch(endpoint as string, {signal: AbortSignal.timeout(15000), redirect: 'error'})
      assert.equal(response.status, 200)
      const result = await response.json() as Report
      assert.equal(result.contract, 'berry-host-relay-fixture-v4'); assert.equal(result.run, run); assert.equal(result.source, source)
      assert.equal(result.runtimeSha256, runtimeSha256); assert.equal(result.volumeSha256, volumeSha256)
      assert.deepEqual(result.publicIngress, publicIngress)
      return result
    }
    context.defer('retain-host-relay', async () => {
      await context.evidence.json('relay', await read())
      await fetch(endpoint as string, {method: 'DELETE', signal: AbortSignal.timeout(10000), redirect: 'error'})
    })
    await read()
    const accepted = await fetch(endpoint as string, {method: 'POST', signal: AbortSignal.timeout(15000), redirect: 'error'})
    assert.equal(accepted.status, 202)
    for (;;) {
      const result = await read()
      if (['complete', 'failed'].includes(result.status)) {
        for (const [i, tenant] of result.tenants.entries()) if (tenant.history) {
          await context.evidence.save(`tenant-${i}-history.bundle`, Buffer.from(tenant.history, 'base64'), 'application/json')
        }
        break
      }
      await delay(500, undefined, {signal: context.signal})
    }
  },
  graders: [{id: 'original-owner-connection', version: '4', required: true, async assess(evidence) {
    const r = await evidence.json<Report>('relay'), t = r.tenants ?? [], streams = r.streams ?? []
    const transport = await evidence.json<{publicIngress: Report['publicIngress']}>('transport')
    const pass = r.status === 'complete' && !r.errors.length && t.length === 2 && streams.length === 2
      && (r.publicIngress === null ? transport.publicIngress === null : !!transport.publicIngress
        && r.publicIngress.origin === transport.publicIngress.origin && r.publicIngress.port === transport.publicIngress.port
        && r.publicIngress.configurationSha256 === transport.publicIngress.configurationSha256)
      && r.creations?.length === 2 && t.every(v => r.creations.filter(c => c.request.id === v.machineId && c.accountId === v.accountId
        && c.statuses.length === 2 && c.statuses.every(s => s === 202) && !c.firstAcknowledgementRead && c.freePeriods === 1
        && c.replayed.id === v.machineId && c.replayed.accountId === v.accountId && c.replayed.desired === 'running'
        && c.rows.length === 1 && c.rows[0]!.id === v.machineId && c.rows[0]!.creation_profile === c.request.profileRevision
        && c.rows[0]!.storage_mib === 256 && c.rows[0]!.desired === 'running').length === 1)
      && r.publications?.length === 2 && t.every(v => r.publications.filter(p => p.id === v.assignment.id
        && p.runtimeId === v.preparation.runtimeId && p.authenticatedHost
        && p.endpoint === v.assignment.endpoint && p.endpoint.startsWith('https://')).length === 1)
      && t[0]!.accountId !== t[1]!.accountId && t[0]!.original.machineId !== t[1]!.original.machineId
      && t[0]!.preparation.runtimeId !== t[1]!.preparation.runtimeId && t[0]!.preparation.volumeId !== t[1]!.preparation.volumeId
      && t.every(v => v.original.machineId === v.throughRelay.machineId && v.original.machineId === v.throughEdge.machineId && !!v.history && v.preparation.networkId === r.network.id)
      && t.every(v => v.custody?.stores.some(store => store.available && store.writable) && v.custody.entries.length === 0)
      && r.crossAccountStatus === 403 && r.edgeCrossAccountStatus === 403 && r.edgeRevokedSessionStatus === 403
      && r.healthyAfterSixSeconds && r.revokedSessionStatus === 403 && r.otherOwnerStillConnected
      && streams.every(s => s.messages >= 5 && s.bytes > 0 && s.content.includes('data: ') && s.closedAt >= s.openedAt + 6000)
      && streams.filter(s => s.machineId === t[0]!.machineId && s.closedAt >= r.revokedAt && s.closedAt - r.revokedAt <= 6000).length === 1
      && r.coordinatorLostAt >= r.revokedAt && r.coordinatorLostAt <= r.controlLostAt
      && r.coordinatorStopped?.pid === 0 && r.coordinatorStopped.signal === 'SIGKILL' && r.coordinatorStopped.stopPreventsRestart
      && Number.isSafeInteger(r.coordinatorStopped.restarts) && r.coordinatorStopped.restarts >= 0
      && r.services.units.some(v => v.name === r.coordinatorStopped.unit)
      && streams.filter(s => s.machineId === t[1]!.machineId && s.closedAt >= r.controlLostAt && s.closedAt - r.controlLostAt <= 6000).length === 1
      && r.lostReceipt.submittedRequests === 1 && !r.lostReceipt.acknowledgementRead && r.lostReceipt.value === r.lostReceipt.retainedValue
      && r.releases.length === 2 && r.releases.every((v, i) => v.phase === 'closed' && v.id === t[i]!.assignment.id
        && v.evidence.processStopped && v.evidence.storageReleased && v.evidence.runtime.runtimeId === t[i]!.preparation.runtimeId
        && v.evidence.runtime.volumeId === t[i]!.preparation.volumeId && v.evidence.runtime.networkId === r.network.id
        && !v.afterStop.Running && v.afterStop.Pid === 0 && Object.values(r.journals).some(j => j.includes(v.evidence.id)))
      && r.heldUntilReconciliation.length === 2 && t.every(v => r.heldUntilReconciliation.includes(v.assignment.id))
      && !r.remainingAllocations.length && !r.final.active.length && !r.final.containers.length && r.final.volumes.length === 2
      && r.final.volumes.every(v => v.retained && !v.mounted && !v.loops.length)
      && r.networkClosed.closed && r.networkClosed.id === r.network.id
      && r.services.units.length === 2 && r.services.units.every(v => !v.databaseCredentialPresent)
      && Object.keys(r.files).length === 8 && !!r.files['client/machines.js'] && Object.values(r.files).every(v => /^[a-f0-9]{64}$/.test(v))
      && /^[a-f0-9]{64}$/.test(r.node.sha256) && r.node.bytes > 0
      && (!r.publicIngress || r.publicIngress.origin.startsWith('https://') && /^[a-f0-9]{64}$/.test(r.publicIngress.configurationSha256)
        && r.ingressRequests.length > 0 && r.ingressRequests.every(v => !v.privateHeaders)
        && r.ingressRequests.filter(v => v.method === 'POST' && v.path === `/api/machines/${t[0]!.machineId}/bundles`).length === 1
        && r.lostReceipt.publicIngress && r.publicAdmission?.length === 3
        && r.publicAdmission.some(v => v.name === 'preflight' && v.status === 204 && v.cors === '*')
        && r.publicAdmission.some(v => v.name === 'human-cross-origin' && v.status === 403)
        && r.publicAdmission.some(v => v.name === 'ticket-with-cookie' && v.status === 403)
        && !!r.publicCancellation && r.publicCancellation.path === `/api/machines/${t[0]!.machineId}/resources/assembly/events`
        && r.publicCancellation.edgeClosedAt >= r.publicCancellation.cancelledAt
        && r.publicCancellation.edgeClosedAt - r.publicCancellation.cancelledAt <= 5000)
    return {status: pass ? 'pass' : 'fail', evidence: ['transport', 'relay', ...t.flatMap((v, i) => v.history ? [`tenant-${i}-history.bundle`] : [])],
      explanation: 'Two ordinary gVisor machines must preserve separate data and account authority through the remote relay, scoped access tickets and isolated Fleet. The coordinator must publish each original runtime through authenticated control. Healthy SSE outlives initial admission; session withdrawal and control loss fence original connections. Independent expiry releases exact runtimes while Fleet retains capacity until reconciliation. Content admission ignores one acknowledgement and never submits again. Optional public ingress additionally requires normal public HTTPS, explicit CORS, refusal of cross-origin human sessions and mixed cookies, stripped private context, forwarded cancellation and exactly one observed content POST. The fixture owns only a finite SSH connection to that separately installed route. Actual Auth uses controlled verification delivery. Permanent deployment, complete hosted sign-in, shared client UX, egress, live mail/inference/payment, CA automation, density and off-host restore remain separate gates.'}
  }}],
})
