import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {GatewayClient} from '@berry/cloud-client/gateway'
import {isIP} from 'node:net'
import {scenario, type Grade, type Grader} from '../scenario.ts'
import {runAudioAttachment} from './audio-attachment.ts'
import {importBundle} from '../../machine/memory/bundle.ts'
import {frequency, retainedAudioInput, sustainedRelay} from '../graders/audio.ts'
import {cloudSubmission} from '../../adapters/models/cloud-operation.ts'

// A separate entrypoint selects real inference. Scenario input never upgrades
// this controlled fixture to Google, and the machine receives no provider key.
export default cloudConversation('controlled')

export function cloudConversation(mode: 'controlled' | 'live') {
  return scenario({id: 'cloud-gemini-conversation' + (mode === 'live' ? '-live' : ''), version: '2', boundary: 'contract', modelMode: mode,
    timeoutMs: mode === 'live' ? 1890000 : 120000, assessmentTimeoutMs: 120000, evidenceBytes: 805306368,
    description: 'One unchanged Cloud call composition through account-funded Gemini and account-issued TURN, with original machine media and independent Cloud accounting.',
    async run(context) {
      const {origin, enrollmentId, fixtureRun, fixtureSource} = context.input
      assert.equal(typeof origin, 'string'); assert.match(origin as string, /^http:\/\/127\.0\.0\.1:\d+$/)
      assert.equal(typeof enrollmentId, 'string'); assert.equal(typeof fixtureRun, 'string'); assert.equal(typeof fixtureSource, 'string')
      assert.equal(typeof context.input.nativeRelay, 'string'); assert.equal(typeof context.input.externalRelay, 'string')
      assert.ok(typeof context.input.expectedRelayAddress === 'string' && isIP(context.input.expectedRelayAddress), 'The original managed relay route must be explicit')
      const providerCredentialsAbsent = ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_APPLICATION_CREDENTIALS'].every(name => process.env[name] === undefined)
      assert.ok(providerCredentialsAbsent, 'Provider credentials belong only to the isolated Cloud fixture')
      await context.evidence.json('credential-boundary', {providerCredentialsAbsent, machineCredential: 'isolated-account-enrollment'})
      const milliseconds = context.input.milliseconds ?? (mode === 'live' ? 1800000 : 15000)
      assert.ok(Number.isSafeInteger(milliseconds) && Number(milliseconds) >= 15000 && Number(milliseconds) <= (mode === 'live' ? 1800000 : 60000))
      const credential = process.env.BERRY_CLOUD_ENROLLMENT_KEY
      assert.ok(credential && /^[A-Za-z0-9_-]{43}$/.test(credential), 'The explicit isolated enrollment credential is required')
      const accounting = async (signal: AbortSignal): Promise<any> => {
        const response = await fetch(origin + '/acceptance', {redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
          headers: {authorization: 'Bearer ' + credential, 'x-berry-enrollment-id': enrollmentId as string}})
        assert.equal(response.status, 200)
        const reader = response.body!.getReader(), chunks: Uint8Array[] = []; let size = 0
        try {
          for (;;) {
            const item = await reader.read(); if (item.done) break
            size += item.value.length; assert.ok(size <= 2097152, 'Bounded fixture accounting evidence is required'); chunks.push(item.value)
          }
        } finally {await reader.cancel().catch(() => {})}
        const value = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks)))
        assert.equal(value.contract, 'berry-cloud-gemini-call-fixture-v1'); assert.equal(value.run, fixtureRun); assert.equal(value.source, fixtureSource)
        assert.equal(value.mode, mode); assert.equal(value.maximumAllocationNano, '10000000000'); assert.equal(value.maximumPosts, 1)
        return value
      }
      context.collect('cloud-accounting', async signal => {
        const deadline = Date.now() + 10000
        let value = await accounting(signal)
        while ((value.activity.active || value.activity.admitting) && Date.now() < deadline) {
          await delay(100, undefined, {signal}); value = await accounting(signal)
        }
        await context.evidence.json('cloud-accounting', value)
      })
      const before = await accounting(context.signal)
      assert.equal(before.requests.length, 0); assert.equal(before.activity.active, 0); assert.equal(before.activity.admitting, 0)
      assert.equal(typeof before.accountId, 'string')
      assert.equal(before.enrollmentId, enrollmentId); assert.deepEqual(before.failures, [])
      assert.ok(before.relay.policy); assert.deepEqual(before.relay.operations, [])
      assert.deepEqual(before.relay.policy.nativeUrls, [context.input.nativeRelay])
      assert.deepEqual(before.relay.policy.clientUrls, [context.input.externalRelay])
      await context.evidence.json('cloud-before', before)
      const account = {origin: origin as string, enrollmentId: enrollmentId as string, credential: async () => credential}
      const discovery = await new GatewayClient(account.origin, account.enrollmentId, account.credential).models(context.signal)
      const profiles = discovery.models.filter(profile => profile.profile === 'berry-cloud-gemini-live-v1')
      assert.equal(profiles.length, 1)
      const profile = profiles[0]!
      assert.equal(profile.profile, 'berry-cloud-gemini-live-v1')
      if (profile.profile !== 'berry-cloud-gemini-live-v1') throw new Error('Expected the isolated Live profile')
      assert.ok(profile.maxDurationSeconds * 1000 >= Number(milliseconds)); assert.equal(profile.outputTokens, 1024); assert.equal(profile.maxTurns, 4)
      assert.equal(profile.reservation, 'bounded-session-tokens-v1')
      await context.evidence.json('discovery', discovery)
      await runAudioAttachment({...context, input: {...context.input, profile: 'conversation', milliseconds}}, undefined,
        {account, accountId: before.accountId, profile, mode})
    },
    graders: [{id: 'funded-call-media-and-accounting', version: '2', required: true, assess: assessCloudCall}],
  })
}

async function assessCloudCall(evidence: Parameters<Grader['assess']>[0]): Promise<Grade> {
  const result = await evidence.json<any>('result'), usage = await evidence.json<any>('usage'), cloud = await evidence.json<any>('cloud-accounting')
  const before = await evidence.json<any>('cloud-before'), discovery = await evidence.json<any>('discovery')
  const credentials = await evidence.json<any>('credential-boundary')
  const executions = await evidence.json<any[]>('executions'), model = await evidence.json<any>('model'), network = await evidence.json<any>('network')
  const source = await evidence.json<any>('source-audio'), continuous = await evidence.json<any>('continuous'), release = await evidence.json<any>('transport-release')
  const decoded = await evidence.json<any>('decoded-output')
  const history = importBundle(await evidence.bytes('history.bundle'), {bytes: 805306368, values: 100000})
  const values = [...history.memory.closure(history.root)].map(ref => history.memory.get(ref)) as any[]
  const original = retainedAudioInput(values, ref => history.memory.get(ref))
  const events = values.flatMap(value => value?.events?.$ref ? JSON.parse(history.memory.get(value.events.$ref) as string) : [])
  const input = events.map(event => event.serverContent?.inputTranscription?.text ?? '').join('')
  const output = events.map(event => event.serverContent?.outputTranscription?.text ?? '').join('')
  const samples = values.reduce((sum, value) => sum + (value?.audio?.samples ?? 0), 0)
  const calls = executions.flatMap(execution => execution.calls)
  const sessions = calls.filter(call => call.target?.id === model.descriptor.connection)
  const audioSources = calls.filter(call => call.target?.id === 'rtc.open_audio'), audioSource = audioSources[0]
  const audio = audioSource?.outcome?.content
  const media = sessions[0]?.outcome?.content?.media, provider = sessions[0]?.outcome?.content?.result
  const replies = executions.flatMap(execution => execution.ports?.[sessions[0]?.id]?.records ?? [])
    .map(record => ({...record, content: history.memory.get(record.content) as any}))
    .filter(record => record.direction === 'output' && record.content?.type === 'session.event'
      && record.content.event?.type === 'response' && record.content.event.complete === true && record.content.event.result?.content?.text?.trim())
  const request = cloud.requests[0], inspection = request?.inspection, rows = request?.observations ?? []
  const reports = rows.filter((row: any) => row.kind === 'usage' && row.reported)
  const reported = reports.reduce((sum: bigint, row: any) => sum + BigInt(row.reported.input) + BigInt(row.reported.output), 0n)
  const coverage = inspection?.coverage, connection = provider?.observation?.connection
  const maximum = cloud.maximumAllocationNano, stimuli = source.stimulusOffsetsMs ?? []
  const relay = cloud.relay?.operations?.[0], relayRequest = relay?.accepted?.request
  const expectedOperation = sessions[0] && cloudSubmission(sessions[0].id, {serviceRevision: model.descriptor.version, input: ''}).id
  const goAways = events.filter(event => event.goAway).length
  const continuations = provider?.observation?.continuations ?? 0
  const sourceJoined = audioSources.length === 1 && audioSource.outcome?.status === 'completed' && audio?.release === 'confirmed'
    && audio.state === 'closed' && media?.scope?.invocation === sessions[0]?.id && media.scope.source === audioSource.id
    && media.scope.milliseconds === model.requestedInputMs && release.remaining === 0 && release.outcomes.length === 1
    && JSON.stringify(release.outcomes[0]) === JSON.stringify(audioSource.outcome)
    && release.observations.every((item: any) => item.release === 'confirmed')
  const relayIssued = cloud.relay?.operations?.length === 1 && relay.phase === 'settled' && relay.id === audio?.relay?.id
    && relay.enrollmentId === cloud.enrollmentId && relay.accountId === cloud.accountId && relay.enrollmentId === audio.relay.enrollmentId
    && relayRequest?.profile === 'berry-cloud-turn-v1' && relayRequest.relayId === cloud.relay.policy.relayId
    && relayRequest.serviceRevision === audio.relay.revision && relayRequest.submission?.id === relay.id
    && relayRequest.submission.serviceRevision === relayRequest.serviceRevision && relayRequest.submission.periodId === 'current'
    && relayRequest.submission.seconds === Math.ceil(model.requestedInputMs / 1000) + 60
    && relayRequest.deadline === audio.relay.expiresAt && relay.receipt?.usage?.issuance === '1'
    && relay.lines.length === 1 && relay.lines[0].meter === cloud.relay.policy.meter && relay.lines[0].charged === '1'
    && JSON.stringify(cloud.relay.policy) === JSON.stringify(before.relay.policy)
  const controlled = cloud.mode !== 'controlled' || cloud.controlled?.connections === 1 && cloud.controlled.responseReports === 1
    && cloud.controlled.inputFrames >= 500 && cloud.controlled.inputFrames <= original.frames - original.omitted
    && cloud.controlled.inputBytes === cloud.controlled.inputFrames * 960
  // The transport's selectedCandidatePairId identifies the route. A pending
  // checklist transaction can coexist with that selected, nominated pair and
  // actual RTP. Preserve its original state; sustainedRelay independently
  // requires connected transport, selected relay addresses and advancing RTP.
  // https://www.w3.org/TR/webrtc-stats/#dom-rtctransportstats-selectedcandidatepairid
  const route = continuous.selectedPair?.local === 'relay' && continuous.selectedPair?.remote === 'relay'
  // The supplier deadline starts before the local media allowance. Preserve the
  // exact observed duration rather than inventing the final input packets.
  const duration = media?.input_samples / 48
  const heard = decoded && !decoded.overflow && stimuli.length === decoded.peaks.length
    && stimuli.every((offset: number) => {
      const peak = decoded.peaks.find((item: any) => item.offset === offset)
      if (!peak || !(peak.rms > 0.005) || !decoded.windows.some((window: any) => window.at >= offset && window.at < offset + 60000 && window.rms > 0.005)) return false
      if (cloud.mode === 'live') return true
      const tone = frequency({sampleRate: decoded.sampleRate, values: peak.values})
      return Math.abs(tone.hz - 660) < 40 && tone.coherentEnergy > 0.3
    })
  const ok = result.outcome.status === 'completed' && sessions.length === 1 && sessions[0].outcome?.status === 'completed'
    && credentials.providerCredentialsAbsent === true && credentials.machineCredential === 'isolated-account-enrollment'
    && sourceJoined && relayIssued && controlled && cloud.failures.length === 0
    && cloud.accountId === before.accountId && cloud.enrollmentId === before.enrollmentId
    && cloud.run === before.run && cloud.source === before.source && cloud.mode === before.mode
    && discovery.enrollmentId === cloud.enrollmentId && discovery.models.some((profile: any) => profile.revision === model.descriptor.version)
    && model.descriptor.funding === 'account-quota'
    && model.descriptor.pricing === null && model.route === 'cloud' && model.real === (cloud.mode === 'live')
    && input.trim().length > 0 && output.trim().length > 0 && samples > 2400 && heard
    && duration >= model.requestedInputMs - 5000 && duration <= model.requestedInputMs && media.closed === true
    && provider?.observation?.transport_joined === true && connection?.transport === 'berry-cloud-gemini-live-v1'
    && original.valid && original.contiguous && original.samples === media.input_samples && original.omitted === (provider.observation.frames_omitted ?? 0)
    && stimuli.length > 0 && stimuli.every((offset: number) => replies.some(record => record.content.media?.input_samples >= offset * 48
      && record.content.media.input_samples < (offset + 60000) * 48))
    && route && network.external === true && sustainedRelay(network, duration)
    && cloud.requests.length === 1 && request.operationId === expectedOperation && request.operationId === connection.operation && inspection.id === connection.operation
    && inspection.enrollmentId === cloud.enrollmentId && connection.enrollment === cloud.enrollmentId && connection.service_revision === model.descriptor.version
    && Number.isSafeInteger(continuations) && continuations >= 0 && continuations <= 4 && (!goAways || continuations > 0)
    && cloud.activity.active === 0 && cloud.activity.admitting === 0 && reports.length > 0
    && new Set(reports.map((row: any) => row.reported.id)).size === reports.length && reported > 0n
    && coverage?.reported === String(reported) && coverage.charged === String(reported) && coverage.companyCovered === '0'
    && coverage.unreported === 'company' && coverage.companyLimitExceeded === false
    && inspection.lines.length === 1 && inspection.lines[0].charged === String(reported)
    && rows.some((row: any) => row.kind === 'result' && row.sessionEnd === 'closed' && row.detail?.localRelease === 'worker-joined')
    && cloud.spend.authorizedNano === maximum && cloud.spend.reservedNano === maximum && cloud.spend.spentNano === '0' && cloud.spend.availableNano === '0' && cloud.spend.deficitNano === '0'
    && usage.pending === 0 && usage.completed === 1 && usage.account_quota_completed === 1 && usage.account_quota_unknown === 1
    && usage.budget_usd === '0' && usage.usd === '0' && usage.uncovered === 0
  return {status: ok ? 'pass' : 'fail', explanation: 'The shipped composition must retain one original account-funded model call, actual relayed media, completed responses to every predeclared stimulus and joined owners. Cloud charges only original reported tokens once and keeps the entire unknown supplier reserve held. A controlled upstream does not prove Google quality. Real-provider results qualify only the observed duration and route; physical acoustics, independent WAN, actual invoice cost and production tariffs remain separate.',
    evidence: ['cloud-before', 'cloud-accounting', 'discovery', 'credential-boundary', 'source-audio', 'source.pcm', 'decoded-output', 'history.bundle', 'executions', 'result', 'usage', 'model', 'network', 'continuous', 'transport-release'],
    metrics: {requestedInputMs: model.requestedInputMs, observedInputMs: duration || 0, retainedInputFrames: original.frames, omittedFrames: original.omitted,
      retainedOutputSamples: samples, providerRequests: cloud.requests.length, reportedCustomerTokens: Number(reported), replies: replies.length,
      replacementRequests: goAways, continuations}}
}
