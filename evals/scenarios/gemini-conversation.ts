import {scenario} from '../scenario.ts'
import {runAudioAttachment} from './audio-attachment.ts'
import {frequency, retainedAudioInput, sustainedRelay, type Samples} from '../graders/audio.ts'
import {importBundle} from '../../machine/memory/bundle.ts'

export default scenario({id: 'gemini-conversation', version: '3', boundary: 'contract', modelMode: 'controlled', timeoutMs: 1860000,
  description: 'The published Gemini call composition, actual Chromium/native audio and the official SDK with a controlled checkpoint peer. An explicit externalRelay additionally qualifies the observed WAN path; set milliseconds to 1800000 for the full duration witness.',
  evidenceBytes: 805306368, assessmentTimeoutMs: 120000,
  run: context => runAudioAttachment({...context, input: {...context.input, profile: 'conversation'}}),
  graders: [{id: 'bounded-conversation-and-continuation', version: '3', required: true, async assess(evidence) {
    const executions = await evidence.json<any[]>('executions'), result = await evidence.json<any>('result')
    const usage = await evidence.json<any>('usage'), protocol = await evidence.json<any>('protocol')
    const model = await evidence.json<any>('model'), release = await evidence.json<any>('transport-release')
    const network = await evidence.json<any>('network')
    const audio = await evidence.json<{connection: number; expectedHz: number; samples: Samples; windows?: Samples[]}[]>('provider-after-continuations')
    const history = importBundle(await evidence.bytes('history.bundle'), {bytes: 805306368, values: 100000})
    const values = [...history.memory.closure(history.root)].map(ref => history.memory.get(ref))
    const original = retainedAudioInput(values, ref => history.memory.get(ref))
    const calls = executions.flatMap(execution => execution.calls)
    const session = calls.filter(call => call.target?.id === 'gemini-live-conversation')
    const outcome = session[0]?.outcome?.content, provider = outcome?.result?.observation
    const source = calls.filter(call => call.target?.id === 'rtc.open_audio')
    const ok = sustainedRelay(network, model.requestedInputMs) && result.outcome.status === 'completed' && session.length === 1 && source.length === 1
      && provider?.worker_joined === true && provider.continuations >= 1 && protocol.contexts === provider.continuations + 1
      && outcome.media.input_samples === model.requestedInputMs * 48 && outcome.media.closed === true
      && original.samples === outcome.media.input_samples && original.valid && original.contiguous
      && original.omitted === provider.frames_omitted
      && usage.completed === 1 && usage.unknown === 1 && usage.uncovered === 0 && usage.pending === 0 && !usage.stopped
      && release.remaining === 0 && source[0]?.outcome?.status === 'completed'
      && audio.length === provider.continuations && audio.every(value => (value.windows ?? [value.samples]).some(samples => {
        const decoded = frequency(samples)
        return Math.abs(decoded.hz - value.expectedHz) < 40 && decoded.coherentEnergy > 0.3
      }) && (!network.external || value.windows?.length === 10))
    return {status: ok ? 'pass' : 'fail', explanation: 'One published call must retain its original audio use across planned provider checkpoint transitions, capture the requested sample allowance, retain unknown cost separately from a conservative budget provision, and join cleanup. External profiles additionally require periodic nominated public relay pairs and increasing bidirectional RTP. No physical devices are used. An unconfirmed checkpoint input tail is not proof of lossless context. Short inputs do not qualify the full 30-minute duration.',
      evidence: ['result', 'executions', 'history.bundle', 'usage', 'protocol', 'model', 'transport-release', 'provider-after-continuations', 'network'],
      metrics: {requestedInputMs: model.requestedInputMs, inputSamples: outcome?.media?.input_samples ?? 0,
        continuations: provider?.continuations ?? 0, omittedFrames: original.omitted, retainedInputFrames: original.frames}}
  }}],
})
