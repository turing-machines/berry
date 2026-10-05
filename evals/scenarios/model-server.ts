import assert from 'node:assert/strict'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {SecretVault} from '../../tests/fixtures/secrets.ts'
import {InferenceClient, InferenceRefusal} from '../../components/model-server/client.ts'
import {InferenceTranscription} from '../../components/model-server/transcription.ts'
import {modelServerPackage} from '../../components/model-server/package.ts'
import {TranscriptionProfile} from '../../components/model-server/profile.ts'
import {readComponentPackage} from '../../components/package.ts'
import {buildDirectory} from '../../adapters/workspace/directory.ts'

export default scenario({id: 'model-server', version: '1', boundary: 'contract', modelMode: 'controlled', timeoutMs: 60000, evidenceBytes: 16777216,
  description: 'The local model-server client pins an exact transcription revision, rejects mismatched audio and unknown results, rotates custody and verifies ordinary process/container package declarations. No ASR quality claim.',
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
    const transcription = new InferenceTranscription(new InferenceClient({url, secret: 'MODEL'}, vault, request), 'speech', 'v1')
    await assert.rejects(transcription.transcribe('AA==', context.signal), InferenceRefusal)
    assert.equal(catalogs, 0)
    mode = 'changed'; await assert.rejects(transcription.transcribe(pcm16, context.signal), /no computation was submitted/)
    assert.equal(submissions.length, 0)
    mode = 'ready'; assert.deepEqual(await transcription.transcribe(pcm16, context.signal), {model: 'speech', revision: 'v1', samples: 320, text: 'Controlled transcript'})
    mode = 'invalid'; await assert.rejects(transcription.transcribe(pcm16, context.signal), /did not match the submitted segment/)
    mode = 'missing'; await assert.rejects(transcription.transcribe(pcm16, context.signal), /computation may have run/)
    assert.equal(submissions.length, 3)
    await vault.remove('MODEL')
    await assert.rejects(transcription.transcribe(pcm16, context.signal)); assert.equal(submissions.length, 3)
    const program = buildDirectory({type: 'directory', children: [{name: 'server.py', value: {type: 'file', executable: false, blob: Buffer.from('raise RuntimeError("Controlled declaration")').toString('base64')}}]})
    for (const [name, runtime] of [['process', program], ['container', {image: 'sha256:' + 'a'.repeat(64)}]] as const) {
      const bytes = modelServerPackage(runtime, [{capability: 'transcribe', model: 'speech', revision: 'v1'}])
      const decoded = readComponentPackage(bytes, [new TranscriptionProfile()])
      assert.deepEqual(decoded.descriptor.capabilities, ['transcribe'])
      assert.deepEqual(decoded.descriptor.dependencies, [name === 'process' ? 'computer' : 'container'])
      await context.evidence.save(name + '.bundle', bytes, 'application/json')
    }
    await context.evidence.json('acceptance', {passed: true, submissions: submissions.length, scope: 'Controlled transport and component package contract; no recognition accuracy or real deployment'})
  },
  graders: [{id: 'model-server-contract', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean; submissions: number}>('acceptance')
    return {status: result.passed && result.submissions === 3 ? 'pass' : 'fail', explanation: 'Exact revision, submitted segment, credential destination and uncertain computation remain distinct. Process and OCI declarations use ordinary component packaging.', evidence: ['acceptance', 'transport', 'process.bundle', 'container.bundle']}
  }}],
})
