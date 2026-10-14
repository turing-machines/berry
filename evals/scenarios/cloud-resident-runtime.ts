import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {scenario} from '../scenario.ts'

export default scenario({id: 'cloud-resident-runtime', version: '3', boundary: 'contract', modelMode: 'none', timeoutMs: 90000, evidenceBytes: 1048576,
  description: 'Two local Cloud accounts use the same ordinary machine pool, retain their History and release independently after contact expiry.',
  async run(context) {
    const {endpoint, run, source, crash} = context.input
    await context.evidence.json('scope', {crash: crash === true})
    assert.equal(typeof endpoint, 'string')
    assert.match(endpoint as string, /^http:\/\/127\.0\.0\.1:\d+\/[a-f0-9-]{36}$/)
    const read = async () => {
      const response = await fetch(endpoint as string, {signal: AbortSignal.timeout(10000), redirect: 'error'})
      assert.equal(response.status, 200)
      const record = await response.json() as any
      assert.equal(record.contract, 'berry-resident-cloud-v1'); assert.equal(record.run, run); assert.equal(record.source, source)
      return record
    }
    context.defer('retain-resident-result', async () => {
      await context.evidence.json('result', await read())
      await fetch(endpoint as string, {method: 'DELETE', signal: AbortSignal.timeout(10000)})
    })
    assert.equal((await fetch(endpoint as string, {method: 'POST', signal: AbortSignal.timeout(10000)})).status, 202)
    for (;;) {
      const value = await read()
      if (['complete', 'failed'].includes(value.status)) break
      await delay(100, undefined, {signal: context.signal})
    }
  },
  graders: [{id: 'resident-ownership', version: '3', required: true, async assess(evidence) {
    const r = await evidence.json<any>('result'), a = r.owners?.[0], b = r.owners?.[1]
    const {crash} = await evidence.json<{crash: boolean}>('scope'), recovered = r.crashRestored
    const pass = r.status === 'complete' && !r.errors.length && r.owners?.length === 2
      && a.account !== b.account && a.machine !== b.machine && a.identity !== b.identity && a.port === b.port
      && a.runtime.pool.runtimeId.startsWith('process:') && a.runtime.pool.runtimeId === b.runtime.pool.runtimeId
      && a.runtime.pool.incarnation === b.runtime.pool.incarnation && a.runtime.runtimeId !== b.runtime.runtimeId
      && r.creation?.length === 2 && r.creation.every((v: any) => v.count === 1 && v.periods === 1)
      && r.crossAccount === 403 && r.peerAfterFirstStop === 200 && r.execution === 'original resident content'
      && r.restored.identity === a.identity && r.restored.volume === a.runtime.volumeId
      && r.updated?.machineId === a.identity && r.updated.volumeId === a.runtime.volumeId && r.updated.peerStatus === 200
      && r.updated.artifact !== a.runtime.artifact && r.updated.inspection?.candidate === r.updated.artifact
      && r.updated.inspection?.status === 'records-compatible' && r.updated.inspection.storageReleased
      && r.updated.receipt?.executionId === r.restored.receipt?.executionId
      && r.coordinatorRestored && r.expiryReleased && r.allocations === 0
      && r.releases?.length === 3 && new Set(r.releases.map((v: any) => v.id)).size === 3
      && r.releases.every((v: any, i: number) => v.activationStopped && !v.processStopped && v.storageReleased
        && v.runtime.pool.incarnation === (crash && i > 0 ? recovered?.newPool.incarnation : a.runtime.pool.incarnation))
      && (!crash || recovered?.identities && recovered.originalVolumes && recovered.termination === 'restarted'
        && recovered.oldPool.incarnation === a.runtime.pool.incarnation && recovered.newPool.incarnation !== recovered.oldPool.incarnation
        && recovered.originalReceipt?.executionId === r.restored.receipt?.executionId)
    return {status: pass ? 'pass' : 'fail', evidence: ['result'],
      explanation: 'Real account creation, Free, exact shared-process routing, cross-account refusal, retained History, coordinator reconstruction and independent lease release must all succeed. This does not certify native tenant isolation, model quality or production density.'}
  }}],
})
