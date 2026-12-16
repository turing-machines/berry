import assert from 'node:assert/strict'
import {once} from 'node:events'
import {isAbsolute, resolve} from 'node:path'
import {createInterface} from 'node:readline'
import {OperatorCredentials} from '../../host/operator-credentials.ts'
import {launch} from '../../tests/fixtures/cli-runtime.ts'
import {runCli, selectRuntime} from '../../tests/fixtures/cli-process.ts'
import {ProcessDriver} from '../drivers/process.ts'
import {scenario} from '../scenario.ts'

export default scenario({id: 'model-server', version: '1', boundary: 'api', modelMode: 'controlled', resources: ['python'], timeoutMs: 60000, evidenceBytes: 131072,
  description: 'A native audio package sends its original recording to an explicitly selected HTTP model server. Rotating the credential fences the running session.',
  async run(context) {
    const pcm16 = Buffer.from([17, 0, 29, 0]).toString('base64')
    const python = context.input.python
    if (typeof python !== 'string' || !isAbsolute(python)) throw new Error('Supply the model server Python 3.12 interpreter with uvicorn installed')
    const server = await ProcessDriver.start(context, 'inference', python, [resolve('evals/fixtures/model-server.py')], 16384, false,
      {PATH: process.env.PATH, PYTHONPATH: resolve('adapters/models/model-server/service'), INFERENCE_KEY: 'original'})
    const lines = createInterface({input: server.child.stdout})
    const [port] = await Promise.race([once(lines, 'line', {signal: context.signal}),
      server.done.then((): never => {throw new Error('Model server failed to start. Check inference/stderr for interpreter or dependency errors.')})])
    lines.close()
    assert.match(port, /^\d+$/)
    const url = 'http://127.0.0.1:' + port, secret = 'ASR_TOKEN'
    const custody = new OperatorCredentials(context.profile)
    await custody.save(secret, 'original', url, context.signal)
    await selectRuntime({BERRY_CONFIG_DIR: context.profile}, 'local')
    const env = {BERRY_CONFIG_DIR: context.profile, BERRY_TRANSCRIPTION: 'model-server', BERRY_MODEL_SERVER: JSON.stringify({url, secret, model: 'speech', revision: 'pinned'}),
      OPENROUTER_API_KEY: '', ANTHROPIC_API_KEY: ''}
    let cleanup = 0
    const serving = await launch({signal: context.signal, after: action => context.defer('runtime-' + ++cleanup, async () => {await action()})},
      context.profile, resolve('packages/audio/berry.json'), undefined, env)
    const input = JSON.stringify({source: {id: 'microphone', encoding: 'pcm_s16le', channels: 1, sampleRate: 16000, samples: 2},
      segments: [{sequence: 0, startSample: 0, samples: 2, pcm16}]})
    const run = async () => {
      const reply = await runCli(['run', serving.entries.transcribe_segments!, '--input', input, '--json'], env, {signal: context.signal})
      assert.equal(reply.code, 0, reply.errors)
      const outcome = JSON.parse(reply.output.trim().split('\n').at(-1)!).value
      assert.equal(outcome.status, 'completed')
      return outcome.value
    }
    const first = await run()
    await custody.save(secret, 'replacement', url, context.signal)
    const second = await run()
    await serving.stop()
    await context.evidence.json('acceptance', {first, second})
  },
  graders: [{id: 'model-server-contract', version: '1', required: true, async assess(evidence) {
    const {first, second} = await evidence.json<{first: {text: string; complete: boolean};
      second: {text: string | null; complete: boolean; segments: {outcome: {status: string}}[]}}>('acceptance')
    const requests = (await evidence.text('inference/stdout')).trim().split(/\r?\n/)
    const catalogs = requests.filter(line => line === 'GET /v1/models').length, computations = requests.filter(line => line === 'POST /v1/infer').length
    const passed = first.complete && first.text === 'two samples' && !second.complete && second.text === null
      && second.segments[0]?.outcome.status === 'failed' && catalogs === 1 && computations === 1
    return {status: passed ? 'pass' : 'fail', explanation: 'The package must report the original transcript and a failed segment after rotation, with exactly one catalog read and one inference.',
      evidence: ['acceptance', 'inference/stdout'], metrics: {catalogs, computations}}
  }}],
})
