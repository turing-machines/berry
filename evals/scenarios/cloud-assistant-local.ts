import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {importBundle} from '../../machine/memory/bundle.ts'

export default scenario({id: 'cloud-assistant-local', version: '1', boundary: 'desktop', modelMode: 'live', timeoutMs: 360000,
  evidenceBytes: 67108864,
  description: 'Packaged shared application signup, local Assistant, actual local Cloud and OpenRouter, exact settlement and retained desktop restart.',
  async run(context) {
    const {origin, enrollmentId, run, source, desktop} = context.input
    assert.ok(typeof origin === 'string' && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
    assert.equal(typeof enrollmentId, 'string'); assert.equal(typeof run, 'string'); assert.equal(typeof source, 'string')
    assert.equal(desktop, true)
    assert.ok(['OPENROUTER_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'ANTHROPIC_API_KEY'].every(name => !process.env[name]))
    const credential = process.env.BERRY_CLOUD_ENROLLMENT_KEY
    assert.ok(credential && /^[A-Za-z0-9_-]{43}$/.test(credential))
    const accounting = async (signal: AbortSignal) => {
      const response = await fetch(origin + '/acceptance', {headers: {authorization: 'Bearer ' + credential,
        'x-berry-enrollment-id': enrollmentId as string}, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(10000)])})
      assert.equal(response.status, 200)
      const bytes = await response.bytes(); assert.ok(bytes.length < 2097152)
      const value = JSON.parse(Buffer.from(bytes).toString())
      assert.equal(value.contract, 'berry-cloud-assistant-fixture-v1'); assert.equal(value.run, run); assert.equal(value.source, source)
      assert.equal(value.desktop, true); assert.equal(value.maximumPosts, 8); assert.equal(value.maximumAllocationNano, '100000000')
      return value
    }
    context.collect('cloud-accounting', async signal => {
      let value = await accounting(signal)
      const until = Date.now() + 10000
      while ((value.activity.active || value.activity.admitting) && Date.now() < until) {
        await delay(100, undefined, {signal}); value = await accounting(signal)
      }
      await context.evidence.json('cloud-accounting', value)
    })
    const before = await accounting(context.signal)
    assert.equal(before.posts.length, 0); assert.equal(before.costs.rows.length, 0)
    await context.evidence.json('cloud-before', before)
    const application = await DesktopDriver.open(context)
    await application.run('evals/journeys/cloud-assistant-local.ts', {origin})
  },
  graders: [{id: 'funded-local-application', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<any>('desktop/result'), cloud = await evidence.json<any>('cloud-accounting')
    const calls = await evidence.json<any>('desktop/calls')
    const execId = calls.calls.find((call: any) => call.name === "computer.exec")?.id
    const history = importBundle(await evidence.bytes('desktop/history.bundle'), {bytes: 67108864, values: 200000})
    const values = [...history.memory.closure(history.root)].map(ref => history.memory.get(ref))
    const events = values.flatMap((value: any) => value && typeof value === 'object' && Array.isArray(value.events) ? value.events : [])
    const stdout = events.some((event: any) => {
      if (event.type !== 'port.message' || event.portId !== execId) return false
      const content = history.memory.get(event.message.content) as any
      return content?.stream === 'stdout' && content.text === '391\n'
    })
    const rows = cloud.costs.rows, native = rows.reduce((sum: bigint, row: any) => sum + BigInt(row.coverage?.native ?? 0), 0n)
    const spent = rows.reduce((sum: bigint, row: any) => sum + BigInt(row.chargedNano ?? 0), 0n)
    const pass = result.passed && result.providerCredentialsAbsent && result.retained && result.generated === 2 && result.executed === 1
      && stdout && events.filter((event: any) => event.type === 'call.dispatched' && event.callId === execId).length === 1
      && events.filter((event: any) => event.type === 'call.completed' && event.callId === execId).length === 1
      && cloud.posts.length === 2 && rows.length === 2 && !cloud.errors.length && !cloud.activity.active && !cloud.activity.admitting
      && new Set(rows.map((row: any) => row.providerId)).size === 2 && new Set(rows.map((row: any) => row.operationId)).size === 2
      && rows.every((row: any) => row.phase === 'settled' && row.machineKind === 'local' && row.accountId === result.accountId
        && row.enrollmentId === result.enrollmentId && row.providerId && row.costEvidence
        && row.conflictingCostObservations === 0 && row.unpostedCostObservations === 0
        && row.coverage?.companyCovered === '0' && row.coverage.charged === row.coverage.native
        && row.quota.length === 1 && row.quota[0].charged === row.coverage.native)
      && native > 0n && String(native) === result.nativeTokens && spent > 0n && spent <= 100000000n
      && cloud.costs.spend.spentNano === String(spent) && cloud.costs.spend.reservedNano === '0' && cloud.costs.spend.deficitNano === '0'
    return {status: pass ? 'pass' : 'fail', explanation: 'One real packaged Assistant turn through local Cloud and OpenRouter, exact original token/cost settlement and retained account/Home after desktop restart. Synthetic verification and isolated funding do not qualify real mail, Stripe, hosted rollout, exhaustion or general model quality.',
      evidence: ['desktop/result', 'desktop/calls', 'desktop/account-before', 'desktop/account-after', 'desktop/history.bundle', 'desktop/reply.png', 'cloud-before', 'cloud-accounting'],
      metrics: {providerPosts: cloud.posts.length, nativeTokens: Number(native), supplierNano: Number(spent)}}
  }}],
})
