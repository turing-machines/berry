import assert from 'node:assert/strict'
import {execFile, execFileSync} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {createServer} from 'node:net'
import {lease} from '../lease.ts'
import {credentials, digest, writeJson} from '../evidence.ts'
import {runExperiment} from '../runner.ts'

// Operator-side finite evaluation fixture, not a machine component. It borrows
// cached model bytes read-only and never starts or edits an existing service.
// Usage: taskset -c 0-1 node evals/fixtures/recall-tei.ts CACHE_VOLUME [LEASE_DIRECTORY]
const root = fileURLToPath(new URL('../../', import.meta.url)), volume = process.argv[2]
assert.ok(volume && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(volume) && process.argv.length >= 3 && process.argv.length <= 4,
  'Supply one existing read-only model cache volume and optionally the shared lease directory for a frozen source copy')
const image = 'ghcr.io/huggingface/text-embeddings-inference@sha256:7f8cbd5fbf27d1ad82450b68ec37e542bbfb0d03e6dc79d6d00242022f2fc4c7'
const revision = '97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3', runtimeRevision = 'f9a0643efb091b2a95dd40f22ce82c5d30b04205'
const model = 'Qwen/Qwen3-Embedding-0.6B', source = '/cache/models--Qwen--Qwen3-Embedding-0.6B/snapshots/' + revision
const files = ['config.json', 'config_sentence_transformers.json', 'model.safetensors', 'modules.json', 'tokenizer.json', 'tokenizer_config.json', '1_Pooling/config.json']
const directory = await mkdtemp(join(tmpdir(), 'berry-recall-quality-')), control = new AbortController()
process.once('SIGINT', () => control.abort()); process.once('SIGTERM', () => control.abort())
const signal = AbortSignal.any([control.signal, AbortSignal.timeout(1800000)])
const common = process.argv[3] ? resolve(process.argv[3])
  : resolve(root, execFileSync('git', ['rev-parse', '--git-common-dir'], {cwd: root, encoding: 'utf8'}).trim(), 'berry-eval-leases')
const endpoint = process.env.DOCKER_HOST ?? execFileSync('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], {encoding: 'utf8'}).trim()
assert.ok(endpoint.startsWith('unix:///'), 'This fixture requires the explicitly selected local Docker daemon')
const command = promisify(execFile)
const docker = async (args: string[], operationSignal = signal) => (await command('docker', ['--host', endpoint, ...args],
  {encoding: 'utf8', maxBuffer: 2097152, timeout: 120000, signal: operationSignal})).stdout.trim()
console.log(JSON.stringify({directory, status: 'waiting-for-eval-laptop'}))
const release = await lease('eval-laptop', directory, common, signal, true)
let container: string | undefined
try {
  await docker(['volume', 'inspect', volume, '--format', '{{.Name}}'])
  const installed = JSON.parse(await docker(['image', 'inspect', image, '--format', '{{json .}}']))
  assert.equal(installed.Id, image.slice(image.indexOf('@') + 1))
  assert.equal(installed.Config.Labels['org.opencontainers.image.revision'], runtimeRevision)
  const originalFiles = (await docker(['run', '--rm', '--network', 'none', '--read-only', '--cpuset-cpus', '0-1', '--cpus', '2',
    '--memory', '128m', '--memory-swap', '128m', '--mount', `type=volume,source=${volume},target=/cache,readonly`,
    '--entrypoint', 'sha256sum', image, ...files.map(file => source + '/' + file)])).split('\n').map(line => {
      const [sha256, path] = line.split(/\s+/); assert.match(sha256!, /^[a-f0-9]{64}$/)
      return {path: path!.slice(source.length + 1), sha256: sha256!}
    })
  assert.equal(originalFiles.find(file => file.path === 'model.safetensors')!.sha256, '0437e45c94563b09e13cb7a64478fc406947a93cb34a7e05870fc8dcd48e23fd')
  const listener = createServer()
  await new Promise<void>(done => listener.listen(0, '127.0.0.1', done))
  const port = (listener.address() as {port: number}).port
  await new Promise<void>(done => listener.close(() => done()))
  const sequenceLimit = {max_seq_length: 512}, limits = {cpus: 2, cpuSet: '0-1', memoryBytes: 6442450944, swapBytes: 0, pids: 128}
  const args = ['--model-id', model, '--revision', revision, '--served-model-name', model, '--dtype', 'float32', '--pooling', 'last-token',
    '--auto-truncate', 'false', '--max-batch-tokens', '512', '--max-batch-requests', '1', '--max-client-batch-size', '1',
    '--max-concurrent-requests', '2', '--tokenization-workers', '1', '--hostname', '127.0.0.1', '--port', String(port)]
  const program = ['set -eu', `mkdir -p /tmp/recall/${model}/1_Pooling`,
    ...files.map(file => `ln -s ${source}/${file} /tmp/recall/${model}/${file}`),
    `printf '%s\\n' '${JSON.stringify(sequenceLimit)}' > /tmp/recall/${model}/sentence_bert_config.json`,
    'cd /tmp/recall', 'exec text-embeddings-router ' + args.join(' ')].join('\n')
  const pipeline = {image, revision, originalFiles, addedFiles: {'sentence_bert_config.json': sequenceLimit}, dtype: 'float32', pooling: 'last-token',
    normalization: 'l2', queryPrefix: 'Instruct: Given a web search query, retrieve relevant passages that answer the query\nQuery:', documentPrefix: ''}
  await writeJson(join(directory, 'provision.json'), {endpoint, image, volume, pipeline, limits, args, program})
  const started = performance.now()
  container = await docker(['run', '-d', '--name', 'berry-recall-quality-' + randomUUID(), '--network', 'host', '--read-only',
    '--user', '65534:65534', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--cpuset-cpus', limits.cpuSet,
    '--cpus', '2', '--memory', '6g', '--memory-swap', '6g', '--pids-limit', String(limits.pids), '--tmpfs', '/tmp:rw,size=134217728,mode=1777',
    '--mount', `type=volume,source=${volume},target=/cache,readonly`, '-e', 'HF_HOME=/tmp/hf', '-e', 'RAYON_NUM_THREADS=2',
    '-e', 'OMP_NUM_THREADS=2', '-e', 'MKL_NUM_THREADS=2', '-e', 'TOKIO_WORKER_THREADS=2', '-e', 'TOKENIZERS_PARALLELISM=false',
    '--entrypoint', '/bin/sh', image, '-ec', program])
  const url = 'http://127.0.0.1:' + port
  let info: Record<string, any> | undefined
  const readySignal = AbortSignal.any([signal, AbortSignal.timeout(600000)])
  while (!info) {
    readySignal.throwIfAborted()
    const state = JSON.parse(await docker(['inspect', container, '--format', '{{json .State}}']))
    assert.equal(state.Running, true, 'The isolated model exited before readiness: ' + JSON.stringify(state))
    info = await fetch(url + '/info', {signal: AbortSignal.any([readySignal, AbortSignal.timeout(2000)]), redirect: 'error'})
      .then(async response => response.ok ? await response.json() as Record<string, any> : undefined).catch(() => undefined)
    if (!info) await delay(500, undefined, {signal: readySignal})
  }
  await writeJson(join(directory, 'ready.json'), {info, startupMs: performance.now() - started})
  assert.equal(info.model_id, model); assert.equal(info.model_sha, revision); assert.equal(info.sha, runtimeRevision)
  assert.equal(info.model_dtype, 'float32'); assert.equal(info.model_type.embedding.pooling, 'last_token')
  assert.equal(info.auto_truncate, false); assert.equal(info.max_input_length, 512)
  const configuration = {url, model: {id: model, revision, runtime_version: info.version, runtime_revision: runtimeRevision, dtype: 'float32',
    pooling: 'last_token', dimensions: 1024, pipeline_revision: 'sha256:' + digest(JSON.stringify(pipeline)),
    query_prefix: pipeline.queryPrefix, document_prefix: '', max_inputs: 1, max_input_bytes: 8192}}
  const deployment = {pipeline, limits, args, info, startupMs: performance.now() - started, container,
    hostConfiguration: JSON.parse(await docker(['inspect', container, '--format', '{{json .HostConfig}}'])),
    stats: JSON.parse(await docker(['stats', '--no-stream', '--format', '{{json .}}', container]))}
  await writeJson(join(directory, 'input.json'), {configuration, deployment})
  console.log(JSON.stringify({directory, status: 'model-ready', startupMs: deployment.startupMs, info, stats: deployment.stats}))
  // The original fixture holds the single host lease through startup, subject,
  // independent grading and cleanup. The nested experiment must not reacquire it.
  const result = await runExperiment({root, scenario: 'evals/scenarios/recall-quality.ts', input: {configuration, deployment},
    environment: {}, hostSecrets: credentials(process.env), signal, timeoutMs: 1200000, requireIsolation: true,
    onStart: directory => console.log(JSON.stringify({directory, status: 'evaluating'}))})
  await writeJson(join(directory, 'result.json'), {directory: result.directory, requested: result.requested, counts: result.counts, trials: result.trials})
  console.log(JSON.stringify({directory: result.directory, counts: result.counts, trials: result.trials}, null, 2))
  process.exitCode = result.trials.length === result.requested && result.trials.every(trial => trial.status === 'pass') ? 0 : 1
} finally {
  try {
    if (container) {
      const cleanup = AbortSignal.timeout(30000)
      try {
        const logs = await command('docker', ['--host', endpoint, 'logs', container], {encoding: 'utf8', maxBuffer: 2097152, timeout: 15000, signal: cleanup})
        await writeFile(join(directory, 'container.log'), logs.stdout + logs.stderr)
        await writeJson(join(directory, 'final-state.json'), JSON.parse(await docker(['inspect', container, '--format', '{{json .State}}'], cleanup)))
        await writeJson(join(directory, 'final-stats.json'), JSON.parse(await docker(['stats', '--no-stream', '--format', '{{json .}}', container], cleanup)))
      } finally {await docker(['rm', '-f', container], cleanup)}
    }
  } finally {await release()}
}
