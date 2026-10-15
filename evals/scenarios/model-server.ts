import assert from 'node:assert/strict'
import {join} from 'node:path'
import {scenario} from '../scenario.ts'
import {SecretVault} from '../../tests/fixtures/secrets.ts'
import {ModelServerClient} from '../../components/model-server/client.ts'
import {ModelServerTranscription} from '../../components/model-server/transcription.ts'
import {ModelCatalog} from '../../machine/models/catalog.ts'

// tests/model-server.test.ts owns revision pinning, segment checks, uncertain
// computation and package declarations; this case keeps only credential removal.
export default scenario({id: 'model-server', version: '3', boundary: 'contract', modelMode: 'controlled', timeoutMs: 60000, evidenceBytes: 16777216,
  description: 'A removed model-server credential refuses the next transcription without submitting it. No ASR quality claim.',
  async run(context) {
    const vault = new SecretVault(join(context.directory, 'vault')), url = 'http://127.0.0.1:7777'
    await vault.set('MODEL', 'controlled-key', [url])
    const submissions: unknown[] = [], pcm16 = Buffer.alloc(640).toString('base64')
    context.collect('transport', async () => context.evidence.json('transport', {submissions}))
    const request: typeof fetch = async (input, options) => {
      assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer controlled-key')
      if (String(input).endsWith('/v1/models'))
        return Response.json({models: [{id: 'speech', ready: true, revision: 'v1', operations: [{name: 'transcription'}]}]})
      submissions.push(JSON.parse(options!.body as string))
      return Response.json({model: 'speech', revision: 'v1', operation: 'transcription', output: {samples: 320, text: 'Controlled transcript'}, usage: {audioSeconds: 0.02}})
    }
    const transcription = new ModelServerTranscription('server', 'speech',
      new ModelServerClient({url, secret: 'MODEL'}, vault, (await vault.use('MODEL', url)).version, request), 'speech', 'v1')
    context.defer('transcription resource', async () => transcription.close())
    const binding = new ModelCatalog([transcription]).bindings[0]!
    assert.ok('tool' in binding)
    const transcribe = () => binding.tool.execute({pcm16}, {id: 'transcription', signal: context.signal})
    assert.equal((await transcribe()).isError, false)
    await vault.remove('MODEL')
    assert.equal((await transcribe()).isError, true)
    await context.evidence.json('acceptance', {passed: submissions.length === 1, submissions: submissions.length, scope: 'Controlled credential removal; no recognition accuracy or real deployment'})
  },
  graders: [{id: 'model-server-contract', version: '2', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean; submissions: number}>('acceptance')
    return {status: result.passed && result.submissions === 1 ? 'pass' : 'fail', explanation: 'A removed credential refuses before another computation is submitted.', evidence: ['acceptance', 'transport']}
  }}],
})
