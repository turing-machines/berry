import assert from 'node:assert/strict'
import {test} from 'node:test'
import {LocalModels} from '../host/local-models.ts'
import {transcriptionRequirement} from '../runtime/models/transcription.ts'
import {audioCall} from './fixtures/audio-capture.ts'

test('only an observed ready revision can run and losing an inference response never repeats the request', async t => {
  const url = 'http://127.0.0.1:8000/service', pcm16 = 'EQAdAA=='
  const source = {MODEL_KEY: 'original', BERRY_MODEL_SERVER: JSON.stringify({url, model: 'speech', revision: 'r1', secret: 'MODEL_KEY'})}
  const phases = ['unreachable', 'changed', 'ready', 'lost', 'invalid'] as const
  let phase: typeof phases[number] = 'unreachable', catalog = 0, computed = 0
  t.mock.method(globalThis, 'fetch', async (address: string, init: RequestInit) => {
    assert.equal(init.redirect, 'error')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer original')
    if (address === url + '/v1/models') {
      catalog++
      if (phase === 'unreachable') throw new Error('catalog unavailable')
      return Response.json({models: [{id: 'speech', revision: phase === 'changed' ? 'r2' : 'r1', ready: true, operations: [{name: 'transcription'}]}]})
    }
    assert.equal(address, url + '/v1/infer')
    computed++
    const input = JSON.parse(init.body as string)
    assert.deepEqual(input, {model: 'speech', revision: 'r1', operation: 'transcription', input: {pcm16}})
    if (phase === 'lost') throw new Error('acknowledgement lost')
    return Response.json({...input, output: {samples: phase === 'invalid' ? 3 : 2, text: 'two'}, usage: {audioSeconds: 2 / 16000}})
  })
  const models = new LocalModels(undefined, undefined, undefined, source)
  const lease = await models.audio(t.signal, 'model-server')
  t.after(() => lease.close())
  const id = lease.facilities.get(transcriptionRequirement.ref)!.id
  const invoke = async () => (await audioCall(lease.facilities, id, {pcm16})).outcome!
  for (phase of phases) {
    const result = await invoke()
    const expected = phase === 'ready' ? 'completed' : phase === 'unreachable' || phase === 'changed' ? 'failed' : 'unknown'
    assert.equal(result.status, expected)
    if (phase === 'ready') assert.deepEqual(result.value, {model: 'speech', revision: 'r1', samples: 2, text: 'two', usage: {audioSeconds: 2 / 16000}})
  }
  source.MODEL_KEY = 'replacement'
  assert.equal((await invoke()).status, 'failed')
  assert.deepEqual({catalog, computed}, {catalog: 5, computed: 3})
})
