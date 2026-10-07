import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {scenario} from '../scenario.ts'

type Report = {contract: string; run: string; source: string; runtimeSha256: string; volumeSha256: string; trial: string;
  status: string; errors: string[]; offlineRouteAbsent: boolean; delayedStartRejected: boolean; released: string;
  first: {machine: {machineId: string}; denied: number; marker: string; history: string};
  second: {machine: {machineId: string}; denied: number; marker: string; history: string};
  observations: {runtime: {runtimeId: string; volumeId: string}; running: boolean; startedAt: string}[];
  releases: {runtime: {runtimeId: string; volumeId: string}; processStopped: boolean; storageReleased: boolean}[];
  launches: {assignment: {id: string}}[];
  control: {unadmitted: string; revision: string; revokedRevision: string; revokedHeartbeat: string; revokedObservation: string;
    fingerprint: string; assignments: {id: string}[]; capacityHeldAfterHostStop: string[]};
  coordinatorBinary: {sha256: string; bytes: number; version: string};
  coordinator: {unit: string; node: string; databaseCredentialSupplied: boolean; databaseCredentialPresent: boolean; transport: string};
  coordinatorExit: {status: number; observation: string};
  coordinatorFiles: Record<string, string>;
  releasedOS: {containerIds: string[]; loopDevices: string[]; mounted: boolean; afterStop: {Running: boolean; Pid: number; ExitCode: number}}[];
  watchdog: {phase: string; active: string[]; evidence: {runtime: {runtimeId: string; volumeId: string}; processStopped: boolean; storageReleased: boolean}};
  final: {active: string[]}}

export default scenario({id: 'cloud-host-worker', version: '4', boundary: 'contract', modelMode: 'none', timeoutMs: 300000,
  evidenceBytes: 33554432,
  description: 'Exercise a scoped mTLS Fleet peer and its real offline gVisor host owner, retaining original disk and History through reconstruction, certificate revocation, independent host expiry and trusted release reconciliation.',
  async run(context) {
    const {endpoint, run, source, runtimeSha256, volumeSha256} = context.input
    assert.equal(typeof endpoint, 'string'); assert.match(endpoint as string, /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9-]{36}$/)
    const read = async () => {
      const response = await fetch(endpoint as string, {signal: AbortSignal.timeout(15000), redirect: 'error'})
      assert.equal(response.status, 200)
      const r = await response.json() as Report
      assert.equal(r.contract, 'berry-host-worker-fixture-v3'); assert.equal(r.run, run); assert.equal(r.source, source)
      assert.equal(r.runtimeSha256, runtimeSha256); assert.equal(r.volumeSha256, volumeSha256)
      return r
    }
    context.defer('retain-cloud-host', async () => {
      await context.evidence.json('host', await read())
      await fetch(endpoint as string, {method: 'DELETE', signal: AbortSignal.timeout(10000), redirect: 'error'})
    })
    await read()
    // One mutating request; read-only polling never repeats the finite subject.
    const accepted = await fetch(endpoint as string, {method: 'POST', signal: AbortSignal.timeout(15000), redirect: 'error'})
    assert.equal(accepted.status, 202)
    for (;;) {
      const r = await read()
      if (['complete', 'failed'].includes(r.status)) {
        if (r.first?.history) await context.evidence.save('first-history.bundle', Buffer.from(r.first.history, 'base64'), 'application/json')
        if (r.second?.history) await context.evidence.save('second-history.bundle', Buffer.from(r.second.history, 'base64'), 'application/json')
        break
      }
      await delay(1000, undefined, {signal: context.signal})
    }
  },
  graders: [{id: 'exact-host-lifecycle', version: '4', required: true, async assess(evidence) {
    const r = await evidence.json<Report>('host')
    const first = r.observations?.[0], second = r.observations?.[1]
    const pass = r.status === 'complete' && r.errors.length === 0 && r.observations.length === 2
      && first?.running && second?.running && first.runtime.runtimeId !== second.runtime.runtimeId
      && first.runtime.volumeId === second.runtime.volumeId && r.releases.length === 2
      && r.releases.every((release, index) => release.processStopped && release.storageReleased
        && release.runtime.runtimeId === r.observations[index]!.runtime.runtimeId && release.runtime.volumeId === first.runtime.volumeId)
      && r.releasedOS.length === 2 && r.releasedOS.every(os => !os.containerIds.length && !os.loopDevices.length && !os.mounted
        && !os.afterStop.Running && os.afterStop.Pid === 0 && os.afterStop.ExitCode === 0)
      && /^[a-f0-9-]{36}$/.test(r.first.machine.machineId) && r.first.machine.machineId === r.second.machine.machineId
      && r.first.denied === 401 && r.second.denied === 401
      && r.first.marker === r.trial && r.second.marker === r.trial && !!r.first.history && !!r.second.history
      && r.watchdog.phase === 'closed' && !r.watchdog.active.length && r.watchdog.evidence.processStopped && r.watchdog.evidence.storageReleased
      && r.watchdog.evidence.runtime.runtimeId === second.runtime.runtimeId && r.watchdog.evidence.runtime.volumeId === second.runtime.volumeId
      && r.released === 'released' && r.delayedStartRejected && r.offlineRouteAbsent && !r.final.active.length
      && r.control.unadmitted === 'authority' && r.control.revision === '2' && r.control.revokedRevision === '3'
      && r.control.revokedHeartbeat === 'authority' && r.control.revokedObservation === 'authority'
      && /^[a-f0-9]{64}$/.test(r.control.fingerprint) && r.control.assignments.length === 1
      && r.control.assignments[0]!.id === r.launches[0]!.assignment.id && r.control.capacityHeldAfterHostStop.length === 1
      && r.control.capacityHeldAfterHostStop[0] === r.launches[1]!.assignment.id
      && /^[a-f0-9]{64}$/.test(r.coordinatorBinary.sha256) && r.coordinatorBinary.bytes > 0
      && r.coordinatorBinary.version === r.coordinator.node && r.coordinator.databaseCredentialSupplied === false
      && r.coordinator.databaseCredentialPresent === false
      && r.coordinator.unit.startsWith('berry-coordinator-eval-') && Object.keys(r.coordinatorFiles).length === 6
      && Object.values(r.coordinatorFiles).every(hash => /^[a-f0-9]{64}$/.test(hash)) && r.coordinatorExit.status === 0
      && /ActiveState=failed\n/.test(r.coordinatorExit.observation) && /ExecMainStatus=1\n/.test(r.coordinatorExit.observation)
    return {status: pass ? 'pass' : 'fail', explanation: 'The exact remote Node coordinator must use mTLS without a database credential to create two ordinary gVisor runtimes on one retained filesystem. Certificate withdrawal must terminate its control loop; independent host expiry must remove/detach the second use while Fleet holds capacity until trusted receipt reconciliation. Original machine identity, workspace and full History must survive. This finite deployment uses a pinned SSH reverse connection for private TLS reachability; it does not qualify automated certificate rotation, general WAN routing, public tenant networking, hosted account UX, density, host reboot, daemon stalls or off-host restore.',
      evidence: ['host', ...(r.first?.history ? ['first-history.bundle'] : []), ...(r.second?.history ? ['second-history.bundle'] : [])]}
  }}],
})
