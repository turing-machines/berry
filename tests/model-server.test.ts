import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {SecretVault} from '../adapters/secrets/vault.ts'
import {InferenceClient, InferenceRefusal} from '../components/model-server/client.ts'
import {InferenceTranscription} from '../components/model-server/transcription.ts'
import {modelServerPackage} from '../components/model-server/package.ts'
import {TranscriptionProfile} from '../components/model-server/profile.ts'
import {readComponentPackage} from '../components/package.ts'
import {buildDirectory} from '../adapters/workspace/directory.ts'

test('a model connection refuses changed contracts before dispatch and never retries a missing inference result', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-model-contract-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const vault = new SecretVault(join(directory, 'custody')), url = 'http://127.0.0.1:7777'
  await vault.set('MODEL', 'fixture-key', [url])
  let mode = 'ready', catalogs = 0
  const submissions: unknown[] = [], pcm16 = Buffer.alloc(640).toString('base64')
  const request: typeof fetch = async (input, options) => {
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer fixture-key')
    assert.equal(options?.redirect, 'error')
    if (String(input).endsWith('/v1/models')) {
      catalogs++
      return Response.json({models: [{id: 'speech', ready: true, revision: mode === 'changed' ? 'v2' : 'v1', operations: [{name: 'transcription'}]}]})
    }
    submissions.push(JSON.parse(options!.body as string))
    if (mode === 'missing') throw new Error('Connection closed after submission')
    return Response.json({model: 'speech', revision: 'v1', operation: 'transcription',
      output: {samples: mode === 'invalid' ? 321 : 320, text: 'Controlled transcript'}, usage: {audioSeconds: 320 / 16000}})
  }
  const transcription = new InferenceTranscription(new InferenceClient({url, secret: 'MODEL'}, vault, request), 'speech', 'v1')
  const signal = new AbortController().signal
  await assert.rejects(transcription.transcribe('AA==', signal), InferenceRefusal)
  assert.equal(catalogs, 0, 'Invalid audio is refused without network access')
  mode = 'changed'
  await assert.rejects(transcription.transcribe(pcm16, signal), /no computation was submitted/)
  assert.equal(submissions.length, 0)
  mode = 'ready'
  assert.deepEqual(await transcription.transcribe(pcm16, signal), {model: 'speech', revision: 'v1', samples: 320, text: 'Controlled transcript'})
  assert.deepEqual(submissions[0], {model: 'speech', revision: 'v1', operation: 'transcription', input: {pcm16}})
  mode = 'invalid'
  await assert.rejects(transcription.transcribe(pcm16, signal), /did not match the submitted segment/)
  mode = 'missing'
  await assert.rejects(transcription.transcribe(pcm16, signal), /computation may have run/)
  assert.equal(submissions.length, 3, 'Neither invalid nor missing results are replayed')
})

test('the model server is distributed through the ordinary component package with multiple exact capabilities', () => {
  const program = buildDirectory({type: 'directory', children: [{name: 'server.py', value: {type: 'file', executable: false,
    blob: Buffer.from('raise RuntimeError("Controlled package only")').toString('base64')}}]})
  const bytes = modelServerPackage(program, [{capability: 'english', model: 'speech-en', revision: 'exact-en'},
    {capability: 'multilingual', model: 'speech-multi', revision: 'exact-multi'}])
  const {descriptor, definition} = readComponentPackage(bytes, [new TranscriptionProfile()])
  assert.equal(descriptor.id, 'berry/model-server')
  assert.deepEqual(descriptor.dependencies, ['computer'])
  assert.deepEqual(descriptor.capabilities, ['english', 'multilingual'])
  assert.ok(definition.implementation === 'component-v1')
  assert.equal((definition.services.server!.configuration as {program: {entry: string}}).program.entry, 'server.py')
  assert.deepEqual(definition.capabilities.multilingual!.definition, {connection: 'server', model: 'speech-multi', revision: 'exact-multi'})
  assert.ok(descriptor.configuration)
  const image = 'example.com/model-server@sha256:' + 'a'.repeat(64)
  const container = readComponentPackage(modelServerPackage({image}, [{capability: 'transcribe', model: 'speech', revision: 'exact'}]), [new TranscriptionProfile()])
  assert.deepEqual(container.descriptor.dependencies, ['container'])
  assert.ok(container.definition.implementation === 'component-v1')
  assert.deepEqual(container.definition.services.server, {driver: 'container', configuration: {image}})
})
