import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {SecretVault} from './fixtures/secrets.ts'
import {ModelServerClient} from '../components/model-server/client.ts'
import {ModelServerTranscription} from '../components/model-server/transcription.ts'
import {modelServerPackage} from '../components/model-server/package.ts'
import {TranscriptionProfile} from '../components/model-server/profile.ts'
import {readComponentPackage} from '../components/package.ts'
import {buildDirectory} from '../adapters/workspace/directory.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {ModelResource, TranscriptionResource} from '../machine/models/resource.ts'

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
  const transcription = new ModelServerTranscription('server', 'speech', new ModelServerClient({url, secret: 'MODEL'}, vault, (await vault.use('MODEL', url)).version, request), 'speech', 'v1')
  assert.ok(transcription instanceof ModelResource && transcription instanceof TranscriptionResource)
  assert.equal('context_length' in transcription.descriptor, false)
  const binding = new ModelCatalog([transcription]).bindings[0]!
  assert.ok('tool' in binding)
  const signal = new AbortController().signal
  const transcribe = (pcm16: string) => binding.tool.execute({pcm16}, {id: 'transcription-' + mode, signal})
  assert.deepEqual(await transcribe('AA=='), {isError: true, content: {error: {type: 'invalid_audio',
    message: 'Supply one nonempty mono PCM16 segment of at most 15 seconds at 16000 Hz; segment longer recordings in the composition'}}})
  assert.equal(catalogs, 0, 'Invalid audio is refused without network access')
  mode = 'changed'
  assert.match(JSON.stringify((await transcribe(pcm16)).content), /no computation was submitted/)
  assert.equal(submissions.length, 0)
  mode = 'ready'
  assert.deepEqual(await transcribe(pcm16), {isError: false, content: {model: 'speech', revision: 'v1', samples: 320, text: 'Controlled transcript', usage: {audioSeconds: 0.02}}})
  assert.deepEqual(submissions[0], {model: 'speech', revision: 'v1', operation: 'transcription', input: {pcm16}})
  mode = 'invalid'
  await assert.rejects(transcribe(pcm16), /did not match the submitted segment/)
  mode = 'missing'
  await assert.rejects(transcribe(pcm16), /computation may have run/)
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
