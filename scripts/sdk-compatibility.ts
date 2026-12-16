import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {extractArchive} from '../adapters/distribution/download.ts'
import {isManagement, isObservation, matchRoute, routes, type RouteId} from '../server/routes.ts'
import {joinChecks, runTests} from './test-run.ts'
import {guardWorkload, workloadWorkers} from './workload.ts'

const execute = promisify(execFile)
const root = fileURLToPath(new URL('../', import.meta.url))
// The reviewed Observation & Control Plane cutover is immutable. Qualify later
// implementations against its original wire program and applications.
const first = 'a4ce03d6664648d211a6f0c18a679344274d8698'
// The reviewed session contract includes durable session forks.
// Original HTTP callers stay pinned independently.
export const sessionContractRevision = 'f9eba16377cb0ca2002a101ccb1a78eaca4c53c0'
const embeddingClient = 'tests/fixtures/embedding-client.mts'
// The management contract selects one model per kind. Pin the independent
// wire program by its bytes so later edits are also exercised against it.
const wireClient = 'tests/fixtures/runtime-wire.ts'
const wireClientBlob = '4f91d7676d231f7728f0c7c86660687389d12ce6'
const guide = 'docs/content/sdk.md', pythonClient = 'tests/fixtures/sdk-client.py'

export function installedSDK(entry: string): string {
  return join(dirname(entry), 'sdk/node/index.js')
}

export async function extractFrozenContract(directory: string, paths: readonly string[], signal: AbortSignal, revision = first) {
  const archive = join(directory, 'contract.tar')
  await execute('git', ['archive', '-o', archive, revision, ...paths], {cwd: root, signal})
  await extractArchive(archive, directory, signal)
}

// A released caller keeps the same address, authority and offline-read semantics.
// Public operations and their existing transport projections are frozen.
async function verifyRoutes(signal: AbortSignal) {
  const {stdout} = await execute('git', ['show', sessionContractRevision + ':sdk/python/berry/routes.json'], {cwd: root, signal})
  const released: Record<string, {method: string; path: string; management?: boolean; observation?: boolean}> =
    JSON.parse(stdout)
  assert.deepEqual(Object.keys(routes).sort(), Object.keys(released).sort(), 'Public route inventory changed')
  for (const [id, route] of Object.entries(released)) {
    assert.ok(Object.hasOwn(routes, id), 'Removed runtime operation: ' + id)
    const candidate = routes[id as RouteId]
    assert.equal(candidate.method, route.method, id + ' HTTP method changed')
    assert.equal(candidate.path, route.path, id + ' HTTP path changed')
    assert.equal(isManagement(id), route.management === true, id + ' management boundary changed')
    assert.equal(isObservation(id), route.observation === true, id + ' observation boundary changed')
    const path = route.path.replace(':session', 'a%2Fb').replace(':view', 'f'.repeat(64)).replace('*', 'file.txt')
    assert.equal(matchRoute(route.method, path)?.id, id, 'Previously published request now selects a different operation: ' + id)
  }
}

async function check(tests: string[], environment: NodeJS.ProcessEnv, description: string, concurrency: number) {
  const result = await runTests(['--test', `--test-concurrency=${concurrency}`, '--test-timeout=120000', ...tests], environment)
  assert.equal(result.code, 0, description + ' failed: ' + result.directory)
  assert.equal(result.signal, null)
  console.log('Verified ' + description)
}

export async function verifyRuntimeContract(signal: AbortSignal, candidate?: {node: string; entry: string}, workers = workloadWorkers()) {
  const environment: NodeJS.ProcessEnv = {...process.env, ...(candidate && {BERRY_CLI_NODE: candidate.node, BERRY_CLI_ENTRY: candidate.entry, BERRY_CLI_EXECUTABLE: ''})}
  const temporary = join(root, '.tmp')
  await mkdir(temporary, {recursive: true})
  const directory = await mkdtemp(join(temporary, 'sdk-contract-'))
  if (!environment.NODE_COMPILE_CACHE && !environment.NODE_V8_COVERAGE && environment.NODE_DISABLE_COMPILE_CACHE !== '1') {
    const cache = join(directory, 'compile-cache')
    await mkdir(cache)
    environment.NODE_COMPILE_CACHE = cache
  }
  try {
    // A separately compiled consumer detects coordinated drift in the runtime, both SDKs and their tests.
    await extractFrozenContract(directory, ['package.json', 'sdk', 'server', 'runtime', 'utils', 'adapters',
      guide, pythonClient], signal)
    await extractFrozenContract(directory, [embeddingClient], signal, sessionContractRevision)
    const python = join(directory, 'sdk/python')
    await verifyRoutes(signal)
    const frozenWire = join(directory, wireClient)
    const {stdout: wire} = await execute('git', ['cat-file', 'blob', wireClientBlob], {cwd: root, signal, encoding: 'buffer'})
    await writeFile(frozenWire, wire)
    const wireChanged = !wire.equals(await readFile(join(root, wireClient)))
    await joinChecks(workers, [
      concurrency => check(['tests/sdk-embedding.test.ts', 'tests/sdk.test.ts'], {...environment,
        BERRY_SDK_MODULE: candidate ? installedSDK(candidate.entry) : '', BERRY_PYTHON_SDK: join(root, 'sdk/python'),
        BERRY_SDK_GUIDE: join(directory, guide), BERRY_EMBEDDING_CLIENT: join(directory, embeddingClient),
        BERRY_PYTHON_CLIENT: join(directory, pythonClient)}, 'frozen applications with the candidate SDKs', concurrency),
      concurrency => check(['tests/sdk.test.ts'], {...environment, BERRY_SDK_MODULE: join(directory, 'sdk/node/index.ts'),
        BERRY_PYTHON_SDK: python}, 'frozen HTTP contract with independent SDKs', concurrency),
      ...(wireChanged ? [(concurrency: number) => check(['tests/runtime-wire.test.ts'], {...environment, BERRY_WIRE_CLIENT: frozenWire}, 'frozen wire contract', concurrency)] : []),
      // Exercise the current consumer once, including when released bytes are identical.
      // Dedicated HTTP representations use their existing real protocol peers.
      concurrency => check(['tests/runtime-wire.test.ts', 'tests/ag-ui.test.ts', 'tests/audio-duplex.test.ts',
        'tests/content-attachments.test.ts', 'tests/sdk-response.test.ts'], {...environment, BERRY_WIRE_CLIENT: ''}, 'runtime transport contracts', concurrency),
    ])
  } finally {await rm(directory, {recursive: true, force: true})}
}

if (import.meta.main) {
  await guardWorkload()
  await verifyRuntimeContract(AbortSignal.timeout(300000))
}
