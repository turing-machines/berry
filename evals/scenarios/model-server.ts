import assert from 'node:assert/strict'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {SecretVault} from '../../tests/fixtures/secrets.ts'
import {ModelServerClient} from '../../components/model-server/client.ts'
import {ModelServerTranscription} from '../../components/model-server/transcription.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'
import {modelServerPackage} from '../../components/model-server/package.ts'
import {TranscriptionProfile} from '../../components/model-server/profile.ts'
import {readComponentPackage} from '../../components/package.ts'
import {buildDirectory} from '../../adapters/workspace/directory.ts'

export default scenario({id: 'model-server', version: '2', boundary: 'contract', modelMode: 'controlled', timeoutMs: 60000, evidenceBytes: 16777216,
  description: 'The model-server client pins an exact transcription revision, rejects mismatched audio and unknown results, rotates custody and verifies ordinary external/process/container package declarations. No ASR quality claim.',
  async run(context) {
    const vault = new SecretVault(join(context.directory, 'vault')), url = 'http://127.0.0.1:7777'
    await vault.set('MODEL', 'controlled-key', [url])
    let mode = 'ready', catalogs = 0
    const submissions: unknown[] = [], pcm16 = Buffer.alloc(640).toString('base64')
    context.collect('transport', async () => context.evidence.json('transport', {catalogs, submissions}))
    const request: typeof fetch = async (input, options) => {
      assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer controlled-key')
      assert.equal(options?.redirect, 'error')
      if (String(input).endsWith('/v1/models')) {
        catalogs++; return Response.json({models: [{id: 'speech', ready: true, revision: mode === 'changed' ? 'v2' : 'v1', operations: [{name: 'transcription'}]}]})
      }
      submissions.push(JSON.parse(options!.body as string))
      if (mode === 'missing') throw new Error('Connection closed after submission')
      return Response.json({model: 'speech', revision: 'v1', operation: 'transcription', output: {samples: mode === 'invalid' ? 321 : 320, text: 'Controlled transcript'}, usage: {audioSeconds: 0.02}})
    }
    const transcription = new ModelServerTranscription('server', 'speech',
      new ModelServerClient({url, secret: 'MODEL'}, vault, (await vault.use('MODEL', url)).version, request), 'speech', 'v1')
    context.defer('transcription resource', async () => transcription.close())
    const binding = new ModelCatalog([transcription]).bindings[0]!
    assert.ok('tool' in binding)
    const transcribe = (pcm16: string) => binding.tool.execute({pcm16}, {id: 'transcription-' + mode, signal: context.signal})
    assert.deepEqual(await transcribe('AA=='), {isError: true, content: {error: {type: 'invalid_audio',
      message: 'Supply one nonempty mono PCM16 segment of at most 15 seconds at 16000 Hz; segment longer recordings in the composition'}}})
    assert.equal(catalogs, 0)
    mode = 'changed'; assert.match(JSON.stringify((await transcribe(pcm16)).content), /no computation was submitted/)
    assert.equal(submissions.length, 0)
    mode = 'ready'; assert.deepEqual(await transcribe(pcm16), {isError: false, content: {model: 'speech', revision: 'v1', samples: 320, text: 'Controlled transcript', usage: {audioSeconds: 0.02}}})
    mode = 'invalid'; await assert.rejects(transcribe(pcm16), /did not match the submitted segment/)
    mode = 'missing'; await assert.rejects(transcribe(pcm16), /computation may have run/)
    assert.equal(submissions.length, 3)
    await vault.remove('MODEL')
    assert.equal((await transcribe(pcm16)).isError, true); assert.equal(submissions.length, 3)
    const program = buildDirectory({type: 'directory', children: [{name: 'server.py', value: {type: 'file', executable: false, blob: Buffer.from('raise RuntimeError("Controlled declaration")').toString('base64')}}]})
    for (const runtime of [{kind: 'external'}, {kind: 'process', program}, {kind: 'container', image: 'sha256:' + 'a'.repeat(64)}] as const) {
      const name = runtime.kind
      const bytes = modelServerPackage(runtime, [{capability: 'transcribe', model: 'speech', revision: 'v1'}])
      const decoded = readComponentPackage(bytes, [new TranscriptionProfile()])
      assert.deepEqual(decoded.descriptor.capabilities, ['transcribe'])
      assert.deepEqual(decoded.descriptor.dependencies, name === 'external' ? [] : [name === 'process' ? 'computer' : 'container'])
      await context.evidence.save(name + '.bundle', bytes, 'application/json')
    }
    await context.evidence.json('acceptance', {passed: true, submissions: submissions.length, scope: 'Controlled transport and component package contract; no recognition accuracy or real deployment'})
  },
  graders: [{id: 'model-server-contract', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean; submissions: number}>('acceptance')
    return {status: result.passed && result.submissions === 3 ? 'pass' : 'fail', explanation: 'Exact revision, submitted segment, credential destination and uncertain computation remain distinct. External, process and OCI declarations use ordinary component packaging.', evidence: ['acceptance', 'transport', 'external.bundle', 'process.bundle', 'container.bundle']}
  }}],
})
