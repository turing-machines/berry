import {scenario} from '../scenario.ts'
import {runAudioAttachment} from './audio-attachment.ts'
import {importBundle} from '../../machine/memory/bundle.ts'

export default scenario({id: 'gemini-audio', version: '2', boundary: 'contract', modelMode: 'live', timeoutMs: 60000,
  description: 'One bounded real Gemini audio use through the published dictation composition, Chromium and native WebRTC, with original input and provider evidence.',
  evidenceBytes: 33554432,
  async run(context) {
    const credential = process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY
    if (!credential) throw new Error('This explicit live evaluation requires the configured Gemini credential')
    await runAudioAttachment({...context, input: {...context.input, profile: 'live', mode: 'dictation'}}, credential)
  },
  graders: [{id: 'reported-transcripts-and-lifecycle', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<any>('result'), usage = await evidence.json<any>('usage')
    const executions = await evidence.json<any[]>('executions')
    const history = importBundle(await evidence.bytes('history.bundle'))
    const retained = [...history.memory.closure(history.root)].map(ref => history.memory.get(ref)) as any[]
    const events = retained.flatMap(value => value?.events?.$ref ? JSON.parse(history.memory.get(value.events.$ref) as string) : [])
    const input = events.map(event => event.serverContent?.inputTranscription?.text ?? '').join('')
    const output = events.map(event => event.serverContent?.outputTranscription?.text ?? '').join('')
    const sessions = executions.flatMap(execution => execution.calls).filter(call => call.target?.id === 'gemini-live-live')
    const media = sessions[0]?.outcome?.content?.media, provider = sessions[0]?.outcome?.content?.result
    const samples = retained.reduce((sum, value) => sum + (value?.audio?.samples ?? 0), 0)
    const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/ +/g, ' ').trim()
    const ok = result.outcome.status === 'completed' && sessions.length === 1
      && words(input).split(' ').length >= 3 && words(input) === words(output)
      && samples > 2400 && media?.input_samples > 48000 && media?.closed === true
      && provider?.observation?.worker_joined === true && usage.pending === 0 && usage.completed === 1 && usage.unknown === 1 && usage.stopped
    return {status: ok ? 'pass' : 'fail', explanation: 'The real provider must report matching nonempty input/output transcripts through one published Native prompt with retained speech and joined owners. Original usage and the unreported continuous-input tail remain unpriced. Matching reports are not independent recognition grading. This does not establish physical microphone quality, acoustic intelligibility, WAN traversal, live barge-in or complete provider pricing.',
      evidence: ['source-audio', 'source.pcm', 'history.bundle', 'executions', 'result', 'usage'], metrics: {retainedOutputSamples: samples, inputSamples: media?.input_samples ?? 0}}
  }}],
})
