import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {scenario} from '../scenario.ts'
import {DesktopDriver} from '../drivers/desktop.ts'

export default scenario({id: 'gemini-call-windows', version: '1', boundary: 'desktop', modelMode: 'live',
  timeoutMs: 240000, evidenceBytes: 67108864,
  description: 'The packaged Voice Call agent, real Gemini and explicit client connection/end in an isolated Windows profile. Synthetic speech is the default; physical mode waits for the participant to connect and end.',
  async run(context) {
    const credentials = ['GEMINI_API_KEY', 'GOOGLE_API_KEY'].filter(key => process.env[key])
    assert.ok(credentials.length, 'The explicit live trial requires a configured Gemini credential')
    const physical = context.input.physical === true
    let speech: {data: string; sha256: string} | undefined
    if (!physical) {
      assert.equal(typeof context.input.speech, 'string', 'Supply the retained mono 48 kHz PCM16 speech fixture path')
      const bytes = await readFile(context.input.speech as string)
      assert.ok(bytes.length > 0 && bytes.length <= 1440000 && bytes.length % 2 === 0)
      speech = {data: bytes.toString('base64'), sha256: createHash('sha256').update(bytes).digest('hex')}
      await context.evidence.save('source.pcm', bytes, 'application/octet-stream')
    }
    const desktop = await DesktopDriver.open(context, {credentials,
      assembly: {path: 'examples/machines/gemini-call/machine.yaml', budgetUSD: '1'}})
    await desktop.run('evals/journeys/gemini-call.ts', {physical, ...(speech ? {speech} : {})})
  },
  graders: [{id: 'published-call', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<any>('desktop/result')
    const calls = result.executions.flatMap((execution: any) => execution.calls)
    const model = calls.filter((call: any) => call.target?.id === 'gemini-live-conversation')
    const audio = calls.filter((call: any) => call.target?.id === 'rtc.open_audio')
    const replies = result.records.filter((record: any) => record.direction === 'output'
      && record.content?.type === 'session.event' && record.content.event?.type === 'response'
      && record.content.event.complete && record.content.event.result?.content?.text?.trim())
    const ok = model.length === 1 && audio.length === 1 && replies.length > 0
      && model[0].outcome?.status === 'completed' && model[0].outcome?.content?.result?.observation?.worker_joined === true
      && audio[0].outcome?.content?.release === 'confirmed'
      && result.connected.captures === 1 && result.connected.received > 0
      && result.ended.tracks.every((state: string) => state === 'ended') && result.ended.peer === 'closed'
      && result.usage.pending === 0 && result.usage.unknown === 1 && result.usage.uncovered === 0 && !result.usage.stopped
    return {status: ok ? 'pass' : 'fail', explanation: 'Requires the published Voice Call agent in the pinned Windows distribution, one real Gemini/audio use, retained speech reply, explicit local release, joined provider/native owners and separate covered unknown cost. Physical mode observes IO but does not certify human intelligibility, echo or hearing without a separate participant report. No external TURN is exercised.',
      evidence: ['desktop/result', 'desktop/call.png', 'desktop/history.bundle', 'desktop/launch/2', 'desktop/evaluation-assembly/2'],
      metrics: {responses: replies.length, capturedInputSamples: model[0]?.outcome?.content?.media?.input_samples ?? 0}}
  }}],
})
