import assert from 'node:assert/strict'
import {spawnSync, type SpawnSyncReturns} from 'node:child_process'
import {mkdir, writeFile} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {performance} from 'node:perf_hooks'
import {fingerprint} from '../../scripts/build-cache.ts'

// Run in a prepared task checkout through npm run workload. Only preparation
// runs here: this comparison never skips or caches a selected behavioral test.
const directory = resolve(process.argv[2] ?? join(tmpdir(), 'berry-check-preparation-' + Date.now()))
await mkdir(dirname(directory), {recursive: true})
await mkdir(directory, {recursive: false})
const npm = process.env.npm_execpath
if (!npm) throw new Error('Run through npm run workload')
const results: {name: string, elapsedMs: number, output: string}[] = []
const outputs = ['adapters/json-render/dist', 'clients/app/src/generated/diagram-runtime.ts',
  'clients/app/src/generated/diagram-assets.ts',
  'components/acp/bridges/node_modules/@agentclientprotocol/claude-agent-acp/dist-berry-session-auth-1']
async function measure(name: string, action: () => void | Promise<void>) {
  const started = performance.now()
  await action()
  results.push({name, elapsedMs: performance.now() - started, output: fingerprint(process.cwd(), outputs)})
  await writeFile(directory + '/comparison.json', JSON.stringify(results, null, 2) + '\n')
}
const original = () => {
  for (const script of ['acp:build', 'ui:build']) {
    const result: SpawnSyncReturns<string> = spawnSync(process.execPath, [npm, 'run', script], {encoding: 'utf8', timeout: 60000, maxBuffer: 1048576})
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stdout + result.stderr)
  }
}
await measure('original-seed', original)
await measure('original-warm', original)
await measure('direct-warm', async () => {
  await import('../../scripts/acp-bridges.ts')
  await import(new URL('../../clients/ui-kit/build.mjs', import.meta.url).href)
})
assert.equal(results[1]!.output, results[2]!.output, 'Existing preparation owners must produce identical bytes')
console.log(JSON.stringify({directory, results}))
