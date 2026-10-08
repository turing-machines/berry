import {scenario} from '../scenario.ts'
import {runAudioAttachment} from './audio-attachment.ts'
import {importBundle} from '../../machine/memory/bundle.ts'
import {retainedAudioInput, sustainedRelay} from '../graders/audio.ts'

export default scenario({id: 'gemini-conversation-live', version: '4', boundary: 'contract', modelMode: 'live', timeoutMs: 1860000,
  description: 'One bounded real Gemini call through the published conversation prompt, Chromium and native WebRTC. Retains original media and separate conservative accounting.',
  evidenceBytes: 805306368, assessmentTimeoutMs: 120000,
  async run(context) {
    const credential = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY
    if (!credential) throw new Error('This explicit live evaluation requires the configured Gemini credential')
    await runAudioAttachment({...context, input: {...context.input, profile: 'conversation', milliseconds: context.input.milliseconds ?? 15000}}, credential)
  },
  graders: [{id: 'real-conversation-and-accounting', version: '4', required: true, async assess(evidence) {
    const result = await evidence.json<any>('result'), usage = await evidence.json<any>('usage')
    const executions = await evidence.json<any[]>('executions')
    const model = await evidence.json<any>('model')
    const network = await evidence.json<any>('network')
    const source = await evidence.json<any>('source-audio')
    const history = importBundle(await evidence.bytes('history.bundle'), {bytes: 805306368, values: 100000})
    const values = [...history.memory.closure(history.root)].map(ref => history.memory.get(ref)) as any[]
    const original = retainedAudioInput(values, ref => history.memory.get(ref))
    const events = values.flatMap(value => value?.events?.$ref ? JSON.parse(history.memory.get(value.events.$ref) as string) : [])
    const input = events.map(event => event.serverContent?.inputTranscription?.text ?? '').join('')
    const output = events.map(event => event.serverContent?.outputTranscription?.text ?? '').join('')
    const samples = values.reduce((sum, value) => sum + (value?.audio?.samples ?? 0), 0)
    const sessions = executions.flatMap(execution => execution.calls).filter(call => call.target?.id === 'gemini-live-conversation')
    const media = sessions[0]?.outcome?.content?.media, provider = sessions[0]?.outcome?.content?.result
    const replies = executions.flatMap(execution => Object.values(execution.ports ?? {}).flatMap((port: any) => port.records ?? []))
      .map(record => ({...record, content: history.memory.get(record.content) as any}))
      .filter(record => record.direction === 'output' && record.content?.type === 'session.event'
        && record.content.event?.type === 'response' && record.content.event.complete === true
        && record.content.event.result?.content?.text?.trim())
    const stimuli = source.stimulusOffsetsMs ?? [0]
    const replacements = events.filter(event => event.goAway).length
    const ok = sustainedRelay(network, model.requestedInputMs) && result.outcome.status === 'completed' && sessions.length === 1 && input.trim().length > 0 && output.trim().length > 0
      && samples > 2400 && media?.input_samples === model.requestedInputMs * 48 && media?.closed === true && provider?.observation?.worker_joined === true
      && (replacements === 0 || provider.observation.continuations >= 1)
      && original.valid && original.contiguous && original.samples === media.input_samples && original.omitted === provider.observation.frames_omitted
      && stimuli.every((offset: number) => replies.some(record => record.content.media?.input_samples >= offset * 48
        && record.content.media.input_samples < (offset + 60000) * 48))
      && usage.pending === 0 && usage.completed === 1 && usage.unknown === 1 && usage.uncovered === 0 && !usage.stopped
    return {status: ok ? 'pass' : 'fail', explanation: 'The actual provider must respond with retained speech to the independently retained input through the published call prompt, capture the requested allowance and end with joined owners. An observed GoAway requires continuation; elapsed time alone cannot establish that the provider requested replacement. Unknown cost remains separate from its conservative budget provision. This qualifies only the recorded duration and observed transitions, not physical sound, independent recognition quality, lossless checkpoint context or invoice reconciliation.',
      evidence: ['source-audio', 'source.pcm', 'history.bundle', 'executions', 'result', 'usage', 'model', 'network'],
      metrics: {requestedInputMs: model.requestedInputMs, retainedOutputSamples: samples, inputSamples: media?.input_samples ?? 0,
        replacementRequests: replacements, continuations: provider?.observation?.continuations ?? 0, omittedFrames: original.omitted, retainedInputFrames: original.frames}}
  }}],
})
