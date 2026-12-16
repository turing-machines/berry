import assert from 'node:assert/strict'
import {test} from 'node:test'
import {writeFile} from 'node:fs/promises'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {LocalModels} from '../host/local-models.ts'
import {transcriptionRequirement} from '../runtime/models/transcription.ts'
import {audioCall} from './fixtures/audio-capture.ts'
import {runCli, selectRuntime} from './fixtures/cli-process.ts'
import {launch} from './fixtures/cli-runtime.ts'
import {storageDirectory} from './fixtures/storage-directory.ts'

test('finite transcription retries confirmed refusals with the selected model and credential revision', async t => {
  const credentials = {OPENROUTER_API_KEY: 'controlled-original'}, {ref} = transcriptionRequirement
  let mode: 'success' | 'changed-model' | 'refused' | 'lost' = 'success', submitted = 0
  t.mock.method(globalThis, 'fetch', async (_url: unknown, init: RequestInit) => {
    submitted++
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer controlled-original')
    if (mode === 'lost') throw new Error('Controlled missing response')
    if (mode === 'refused') return Response.json({error: {message: 'Controlled refusal'}}, {status: 429, headers: {'retry-after': '60'}})
    const request = JSON.parse(init.body as string)
    return Response.json({model: mode === 'changed-model' ? 'another-model' : request.model,
      choices: [{finish_reason: 'stop', message: {content: '{"text":"observed"}'}}], usage: {prompt_tokens: 1}})
  })
  const configured = new LocalModels(undefined, undefined, undefined, credentials)
  const defaults = await configured.audio(t.signal)
  try {assert.equal(defaults.facilities.has(ref), false)} finally {await defaults.close()}
  await assert.rejects(configured.audio(t.signal, 'openrouter-nonexistent'), /transcription binding/)
  // Each host scope owns a new credential activation. Closing an earlier
  // scope withdraws its private access, including previously linked bindings.
  const explicit = await new LocalModels(undefined, undefined, undefined, credentials).audio(t.signal, 'openrouter-transcribe')
  t.after(() => explicit.close())
  const selected = explicit.facilities.get(ref)!
  const transcribe = async (pcm16: string) => (await audioCall(new Map([[ref, selected]]), selected.id, {pcm16})).outcome!
  const pcm16 = Buffer.alloc(640).toString('base64')
  assert.equal((await transcribe('AA==')).status, 'failed')
  assert.equal(submitted, 0)
  for (mode of ['success', 'changed-model', 'refused', 'lost'] as const) {
    const before: number = submitted
    const result = await transcribe(pcm16)
    assert.equal(submitted - before, 1)
    if (mode === 'success') assert.deepEqual(result.value, {text: 'observed', samples: 320, model: 'google/gemini-2.5-flash-lite',
      revision: 'google/gemini-2.5-flash-lite', usage: {prompt_tokens: 1}})
    if (mode === 'changed-model') {assert.equal(result.status, 'failed'); assert.deepEqual((result.value as {usage: unknown}).usage, {prompt_tokens: 1})}
    if (mode === 'refused') assert.equal(result.status, 'failed')
    if (mode === 'lost') assert.equal(result.status, 'unknown')
  }
  credentials.OPENROUTER_API_KEY = 'controlled-different'
  const before = submitted
  assert.equal((await transcribe(pcm16)).status, 'failed')
  assert.equal(submitted, before, 'A changed credential cannot dispatch')
})

test('berry run installs the audio package and transcribes its original samples with the selected credential', {timeout: 60000}, async t => {
  const directory = await storageDirectory(t, 'berry-cli-speech-')
  const profile = directory.path
  const source = resolve('packages/audio/berry.json'), hook = join(profile, 'supplier.mjs')
  // Intercept the paid supplier in each host process. The installed client
  // still reaches the listening runtime over its ordinary HTTP transport.
  await writeFile(hook, `import assert from 'node:assert/strict'
globalThis.fetch = async (url, init) => {
  assert.equal(String(url), 'https://openrouter.ai/api/v1/chat/completions')
  assert.equal(new Headers(init.headers).get('authorization'), 'Bearer controlled-speech')
  const request = JSON.parse(init.body)
  const wav = Buffer.from(request.messages[1].content[0].input_audio.data, 'base64')
  assert.deepEqual([...wav.subarray(44)], [17, 0, 29, 0])
  return Response.json({model: request.model, choices: [{finish_reason: 'stop', message: {content: '{"text":"two samples"}'}}],
    usage: {prompt_tokens: 1}})
}`)
  const env = {BERRY_CONFIG_DIR: profile, BERRY_TRANSCRIPTION: 'openrouter-transcribe', OPENROUTER_API_KEY: 'controlled-speech',
    ANTHROPIC_API_KEY: '', BERRY_MODEL_PROVIDER: '', BERRY_MODEL: '',
    NODE_OPTIONS: [process.env.NODE_OPTIONS, '--import=' + pathToFileURL(hook).href].filter(Boolean).join(' ')}
  const input = JSON.stringify({source: {id: 'microphone', encoding: 'pcm_s16le', sampleRate: 16000, channels: 1, samples: 2},
    segments: [{sequence: 0, startSample: 0, samples: 2, pcm16: Buffer.from([17, 0, 29, 0]).toString('base64')}]})
  const host = await launch(directory, profile, undefined, undefined, env)
  await selectRuntime(env, 'local')
  const installed = await runCli(['run', source, '--export', 'transcribe_segments', '--input', input, '--json'],
    {BERRY_CONFIG_DIR: profile}, {signal: t.signal})
  assert.equal(installed.code, 0, installed.errors)
  const outcome = JSON.parse(installed.output.trim().split('\n').at(-1)!).value
  assert.equal(outcome.status, 'completed')
  assert.equal(outcome.value.text, 'two samples', installed.output)
  await host.stop()
})
