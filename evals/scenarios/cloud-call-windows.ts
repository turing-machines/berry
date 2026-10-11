import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {isIP} from 'node:net'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'
import {frequency, retainedAudioInput} from '../graders/audio.ts'
import {cloudSubmission} from '../../adapters/models/cloud-operation.ts'
import {importBundle} from '../../machine/memory/bundle.ts'

export default cloudCallWindows()

export function cloudCallWindows(duration = false) {return scenario({id: duration ? 'cloud-call-duration-windows' : 'cloud-call-windows', version: '2', boundary: 'desktop', modelMode: 'controlled',
  timeoutMs: duration ? 2100000 : 360000, assessmentTimeoutMs: 120000, evidenceBytes: duration ? 805306368 : 134217728,
  description: 'Packaged default signup, reviewed account models and Voice Call through actual isolated Cloud owners with controlled upstream audio and managed TURN.',
  async run(context) {
    const {origin, enrollmentId, fixtureRun, fixtureSource, desktop, expectedRelayAddress} = context.input
    assert.ok(typeof origin === 'string' && /^http:\/\/127\.0\.0\.1:\d+$/.test(origin))
    assert.equal(typeof enrollmentId, 'string'); assert.equal(typeof fixtureRun, 'string'); assert.equal(typeof fixtureSource, 'string')
    assert.ok(desktop && typeof desktop === 'object' && !Array.isArray(desktop)
      && 'mode' in desktop && desktop.mode === 'signup' && 'email' in desktop && typeof desktop.email === 'string')
    assert.ok(typeof expectedRelayAddress === 'string' && isIP(expectedRelayAddress))
    assert.ok(['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENROUTER_API_KEY', 'ANTHROPIC_API_KEY'].every(name => !process.env[name]),
      'Provider keys must not enter the desktop evaluator')
    const credential = process.env.BERRY_CLOUD_ENROLLMENT_KEY
    assert.ok(credential && /^[A-Za-z0-9_-]{43}$/.test(credential))
    const accounting = async (signal: AbortSignal): Promise<any> => {
      const response = await fetch(origin + '/acceptance', {redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
        headers: {authorization: 'Bearer ' + credential, 'x-berry-enrollment-id': enrollmentId as string}})
      assert.equal(response.status, 200)
      const reader = response.body!.getReader(), chunks: Uint8Array[] = []; let size = 0
      try {
        for (;;) {const item = await reader.read(); if (item.done) break
          size += item.value.length; assert.ok(size <= 2097152); chunks.push(item.value)}
      } finally {await reader.cancel().catch(() => {})}
      const value = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks)))
      assert.equal(value.contract, 'berry-cloud-gemini-call-fixture-v1')
      assert.equal(value.run, fixtureRun); assert.equal(value.source, fixtureSource); assert.equal(value.mode, 'controlled')
      assert.equal(value.maximumPosts, 1); assert.equal(value.maximumAllocationNano, '10000000000')
      assert.ok(value.desktop); assert.equal(value.admin.enrollmentId, enrollmentId)
      return value
    }
    context.collect('cloud-accounting', async signal => {
      let value = await accounting(signal)
      const deadline = Date.now() + 10000
      while ((value.activity.active || value.activity.admitting) && Date.now() < deadline) {
        await delay(100, undefined, {signal}); value = await accounting(signal)
      }
      await context.evidence.json('cloud-accounting', value)
    })
    const before = await accounting(context.signal)
    assert.equal(before.desktop.identity, null); assert.equal(before.requests.length, 0)
    assert.equal(before.desktop.finiteRequests, 0); assert.deepEqual(before.failures, [])
    assert.equal(before.desktop.duration === true, duration, 'Long acceptance requires its own explicitly bounded Cloud fixture')
    assert.ok(before.relay.policy); assert.deepEqual(before.relay.operations, [])
    await context.evidence.json('cloud-before', before)
    await context.evidence.json('credential-boundary', {providerCredentialsAbsent: true, observerCredentialOnly: true,
      account: 'ordinary-signup-and-local-enrollment', expectedRelayAddress})
    const client = await DesktopDriver.open(context, {credentials: [],
      observerCredentials: ['BERRY_CLOUD_ENROLLMENT_KEY', 'BERRY_CLOUD_ACCEPTANCE_PASSWORD'],
      account: 'external', assembly: {path: 'assemblies/assistant/machine.yaml', budgetUSD: '0'}})
    await client.run('evals/journeys/cloud-call.ts', {origin, enrollmentId, desktop, duration})
  },
  graders: [{id: 'packaged-funded-call', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<any>('desktop/result'), cloud = await evidence.json<any>('cloud-accounting')
    const before = await evidence.json<any>('cloud-before'), credentials = await evidence.json<any>('credential-boundary')
    const calls = result.executions.flatMap((execution: any) => execution.calls)
    // The Native session Step returns its child's result. Only the original
    // model Tool is a dispatch; the propagated parent result is not another use.
    const models = calls.filter((call: any) => call.target?.kind === 'tool'
      && call.outcome?.content?.result?.observation?.connection?.transport === 'berry-cloud-gemini-live-v1')
    const sources = calls.filter((call: any) => call.target?.id === 'rtc.open_audio')
    const model = models[0], source = sources[0], connection = model?.outcome?.content?.result?.observation?.connection
    const request = cloud.requests[0], inspection = request?.inspection, relay = cloud.relay.operations[0]
    const media = model?.outcome?.content?.media, relayRequest = relay?.accepted?.request
    const history = importBundle(await evidence.bytes('desktop/history.bundle'), {bytes: duration ? 805306368 : 134217728, values: 200000})
    const original = retainedAudioInput([...history.memory.closure(history.root)].map(ref => history.memory.get(ref)), ref => history.memory.get(ref))
    const reported = request?.observations.filter((row: any) => row.kind === 'usage' && row.reported) ?? []
    const decoded = frequency({sampleRate: result.connected.sampleRate, values: result.connected.peak})
    const route = result.connected.selected
    const network = result.network as {at: number; elapsed: number; peer: string; received: number; selected: any}[]
    const sustained = !duration || media?.input_samples / 48 >= 1795000 && media.input_samples / 48 <= 1800000
      && network.length >= 100 && network.at(-1)!.elapsed - network[0]!.elapsed >= 1780000
      && result.events.overflow === false && result.events.items.some((event: any) => event.kind === 'connectionstatechange' && event.state === 'connected')
      && !result.events.items.some((event: any) => ['disconnected', 'failed'].includes(event.state))
      && network.every((item, index) => item.peer === 'connected' && item.selected?.nominated === true
        && item.selected.local === 'relay' && item.selected.remote === 'relay'
        && item.selected.localAddress === credentials.expectedRelayAddress && item.selected.remoteAddress === credentials.expectedRelayAddress
        && (!index || item.elapsed - network[index - 1]!.elapsed <= 45000 && item.received > network[index - 1]!.received))
    const ok = result.duration === duration && result.signup && result.verification && result.homeEditable && result.applicationCredentialsAbsent && result.reload && result.reviewed.includes('Voice Call')
      && models.length === 1 && sources.length === 1 && result.executions.every((execution: any) => execution.outcome?.status === 'completed')
      && sustained && model.outcome.status === 'completed' && model.outcome.content.result.observation.transport_joined === true
      && source.outcome?.status === 'completed' && source.outcome.content.release === 'confirmed' && source.outcome.content.state === 'closed'
      && media?.closed === true && media.scope?.invocation === model.id && media.scope.source === source.id && media.scope.milliseconds === 1800000
      && original.valid && original.contiguous && original.samples === media.input_samples && original.omitted === 0
      && result.connected.captures === 1 && result.connected.peers === 1 && result.connected.peer === 'connected'
      && result.connected.received > 0 && result.connected.rms > 0.005 && Math.abs(decoded.hz - 660) < 40 && decoded.coherentEnergy > 0.3
      && route?.nominated === true && route.local === 'relay' && route.remote === 'relay'
      && route.localAddress === credentials.expectedRelayAddress && route.remoteAddress === credentials.expectedRelayAddress
      && result.ended.captures === 1 && result.ended.peers === 1 && result.ended.peer === 'closed'
      && result.ended.tracks.length === 1 && result.ended.tracks.every((state: string) => state === 'ended')
      && cloud.run === before.run && cloud.source === before.source && cloud.mode === 'controlled' && cloud.failures.length === 0
      && cloud.desktop.verified && cloud.desktop.verificationVisits === 1 && cloud.desktop.finiteRequests === 0
      && cloud.desktop.identity.enrollmentId === result.account.enrollmentId && cloud.enrollmentId === result.account.enrollmentId
      && cloud.accountId === result.account.accountId && cloud.admin.enrollmentId !== cloud.enrollmentId
      && cloud.requests.length === 1 && connection.enrollment === cloud.enrollmentId && connection.operation === request.operationId
      && request.operationId === cloudSubmission(model.id, {serviceRevision: connection.service_revision, input: ''}).id
      && reported.length === 1 && reported[0].reported.input === '10' && reported[0].reported.output === '5'
      && inspection.coverage?.reported === '15' && inspection.coverage.charged === '15' && inspection.coverage.unreported === 'company'
      && inspection.lines.length === 1 && inspection.lines[0].charged === '15'
      && cloud.relay.operations.length === 1 && relay.id === source.outcome.content.relay.id && relay.phase === 'settled'
      && relay.accountId === cloud.accountId && relay.enrollmentId === cloud.enrollmentId
      && source.outcome.content.relay.enrollmentId === cloud.enrollmentId && relayRequest?.profile === 'berry-cloud-turn-v1'
      && relayRequest.relayId === cloud.relay.policy.relayId && relayRequest.serviceRevision === source.outcome.content.relay.revision
      && relayRequest.submission?.id === relay.id && relayRequest.submission.serviceRevision === relayRequest.serviceRevision
      && relayRequest.submission.periodId === 'current' && relayRequest.submission.seconds === 1860
      && relayRequest.deadline === source.outcome.content.relay.expiresAt
      && relay.lines.length === 1 && relay.lines[0].charged === '1'
      && cloud.controlled.connections === 1 && cloud.controlled.responseReports === 1 && cloud.controlled.inputFrames >= 500
      && cloud.activity.active === 0 && cloud.activity.admitting === 0 && result.usage.pending === 0
      && result.usage.account_quota_completed === 1 && result.usage.account_quota_unknown === 1 && result.usage.uncovered === 0
      && result.usage.budget_usd === '0' && result.usage.usd === '0'
      && cloud.spend.reservedNano === cloud.maximumAllocationNano && cloud.spend.availableNano === '0' && cloud.spend.spentNano === '0'
    return {status: ok ? 'pass' : 'fail', explanation: 'Requires actual packaged signup/verification, separate local enrollment, editable Home and explicit model/agent review, one Cloud-funded call and managed relay, independently decoded controlled reply and joined owners. Charges exactly 15 confirmed tokens once and keeps unknown supplier liability reserved. The duration mode additionally requires thirty minutes of contiguous input, advancing relay RTP and no observed connection loss. Controlled upstream proves product mechanics, not Google quality, physical acoustics, an independent network route or production prices.',
      evidence: ['desktop/result', 'desktop/history.bundle', 'desktop/home-ready.png', 'desktop/connected.png', 'cloud-before', 'cloud-accounting', 'credential-boundary'],
      metrics: {modelCalls: models.length, audioUses: sources.length, frequencyHz: decoded.hz, coherence: decoded.coherentEnergy,
        customerTokens: Number(inspection?.coverage?.charged ?? 0), relayIssuances: cloud.relay.operations.length,
        observedInputMs: media?.input_samples / 48 || 0, networkSamples: network.length}}
  }}],
})}
