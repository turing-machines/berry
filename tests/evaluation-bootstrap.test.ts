import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {heapLimit, modulePreloads} from '../utils/node-arguments.ts'

test('Windows evaluator bootstrap resolves captured Cloud exports without using an ambient workspace package', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-evaluator-bootstrap-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const subject = join(directory, 'subject'), client = join(subject, 'cloud/client')
  const ambient = join(directory, 'ambient'), ambientClient = join(ambient, 'node_modules/@berry/cloud-client')
  await mkdir(join(subject, 'evals/windows'), {recursive: true})
  await mkdir(client, {recursive: true}); await mkdir(ambientClient, {recursive: true})
  await mkdir(join(ambient, 'node_modules/fixture-dependency'), {recursive: true})
  await writeFile(join(subject, 'package.json'), JSON.stringify({type: 'module'}))
  const bootstrap = join(subject, 'evals/windows/bootstrap.mjs'), bridge = join(subject, 'evals/windows/bridge.ts')
  await writeFile(bootstrap, await readFile(new URL('../evals/windows/bootstrap.mjs', import.meta.url)))
  await writeFile(join(subject, 'evals/windows/dependencies.mjs'), await readFile(new URL('../evals/windows/dependencies.mjs', import.meta.url)))
  await writeFile(join(client, 'package.json'), JSON.stringify({name: '@berry/cloud-client', type: 'module', exports: {
    '.': {types: './index.d.ts', default: './index.js'}, './machines': {types: './machines.d.ts', default: './machines.js'},
  }}))
  await writeFile(join(client, 'index.js'), 'export const value = "captured-client"')
  await writeFile(join(client, 'operation.js'), 'export const operation = "captured-operation"')
  await writeFile(join(client, 'machines.js'), 'import {operation} from "./operation.js"; export const machines = operation')
  await writeFile(join(ambientClient, 'package.json'), JSON.stringify({name: '@berry/cloud-client', type: 'module', exports: {
    '.': './index.js', './machines': './machines.js', './ambient-only': './index.js',
  }}))
  await writeFile(join(ambientClient, 'index.js'), 'export const value = "WRONG-AMBIENT-CLIENT"')
  await writeFile(join(ambientClient, 'machines.js'), 'export const machines = "WRONG-AMBIENT-MACHINES"')
  await writeFile(join(ambient, 'node_modules/fixture-dependency/package.json'), JSON.stringify({name: 'fixture-dependency', type: 'module', exports: './index.js'}))
  await writeFile(join(ambient, 'node_modules/fixture-dependency/index.js'), 'export const dependency = "recorded-dependency"')
  const configuration = join(directory, 'configuration.json')
  await writeFile(configuration, JSON.stringify({dependencies: join(ambient, 'anchor.cjs')}))
  const run = () => spawnSync(process.execPath, [bootstrap, configuration], {cwd: subject, encoding: 'utf8', timeout: 10000})
  const ordinary = 'import {value} from "@berry/cloud-client"; import {machines} from "@berry/cloud-client/machines"; import {dependency} from "fixture-dependency"; process.stdout.write([value, machines, dependency].join(":"))'
  await writeFile(bridge, ordinary)
  // There is deliberately no node_modules link under the subject. This models
  // the exact Windows/WSL boundary that requires the evaluator's fallback.
  const accepted = run()
  assert.equal(accepted.status, 0, accepted.stderr)
  assert.equal(accepted.stdout, 'captured-client:captured-operation:recorded-dependency')
  await writeFile(join(subject, 'worker.mjs'), ordinary)
  await writeFile(bridge, `import {Worker} from 'node:worker_threads';
    const worker = new Worker(new URL('../../worker.mjs', import.meta.url), {execArgv: process.execArgv});
    await new Promise((resolve, reject) => {worker.on('error', reject); worker.on('exit', code => code ? reject(Error('Worker failed')) : resolve())})`)
  const worker = run()
  assert.equal(worker.status, 0, worker.stderr)
  assert.equal(worker.stdout, 'captured-client:captured-operation:recorded-dependency')
  // A process owner is a separate process with a minimal environment and only
  // the module preloads of its parent: the preload's own URL carries the root.
  await writeFile(bridge, `import {fork} from 'node:child_process';
    const child = fork(new URL('../../worker.mjs', import.meta.url), [], {execArgv: process.execArgv, env: {PATH: process.env.PATH ?? ''}, stdio: 'inherit'});
    await new Promise((resolve, reject) => {child.on('error', reject); child.on('exit', code => code ? reject(Error('Child failed')) : resolve())})`)
  const child = run()
  assert.equal(child.status, 0, child.stderr)
  assert.equal(child.stdout, 'captured-client:captured-operation:recorded-dependency')
  await writeFile(bridge, 'import {value} from "@berry/cloud-client/ambient-only"; process.stdout.write(value)')
  const unknown = run()
  assert.notEqual(unknown.status, 0)
  assert.match(unknown.stderr, /ERR_PACKAGE_PATH_NOT_EXPORTED/)
  assert.equal(unknown.stdout, '')
  await writeFile(bridge, ordinary)
  await rm(join(client, 'machines.js'))
  const missing = run()
  assert.notEqual(missing.status, 0)
  assert.match(missing.stderr, /MODULE_NOT_FOUND/)
  assert.equal(missing.stdout, '', 'Missing captured bytes never fall back to the ambient client')
})

test('a Berry child keeps its parent\'s module preloads, and a process its heap limit, and nothing else', () => {
  assert.deepEqual(modulePreloads(['--max-old-space-size=4096', '--import', 'file:///hook.mjs?dependencies=C%3A%5Cdeps', '--inspect', '--require=setup.cjs', '--expose-gc']),
    ['--import', 'file:///hook.mjs?dependencies=C%3A%5Cdeps', '--require=setup.cjs'])
  assert.deepEqual(heapLimit(['--import', 'hook.mjs', '--max-old-space-size', '512', '--inspect']), ['--max-old-space-size', '512'])
  assert.deepEqual(heapLimit(['--max-old-space-size=4096']), ['--max-old-space-size=4096'])
})
