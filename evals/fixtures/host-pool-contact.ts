import assert from 'node:assert/strict'
import {spawn, execFile} from 'node:child_process'
import {createHash, randomUUID} from 'node:crypto'
import {request, Agent} from 'node:http'
import {mkdir, mkdtemp, readFile, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {isAbsolute, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'
import {setTimeout as delay} from 'node:timers/promises'
import {buildAssembly} from '../../composition/assembly.ts'
import {guardWorkload} from '../../scripts/workload.ts'

const [output, sizes = '100,1000,10000'] = process.argv.slice(2), targets = sizes.split(',').map(Number)
assert.ok(output && isAbsolute(output) && targets.every((n,i) => Number.isSafeInteger(n) && n > 0 && n <= 100000 && (!i || n > targets[i-1]!)))
await guardWorkload()
await mkdir(output, {mode: 0o700})
const root = await mkdtemp(join(tmpdir(), 'berry-contact-')), endpoint = join(root, 'control.json')
let socket: string
await mkdir(join(root, 'agent')); await mkdir(join(root, 'volumes'))
await writeFile(join(root, 'agent/package.yaml'), 'kind: agent\nname: fixture/echo\nversion: "1"\ntitle: Echo\ndescription: Return input.\nentry: echo\n')
await writeFile(join(root, 'agent/echo.md'), '---\nname: echo\ndescription: Return input.\nlanguage: javascript\ninput: {type: string}\noutput: {type: string}\n---\nexport default input => input\n')
const declaration = join(root, 'assembly.yaml'), bundlePath = join(root, 'machine.bundle')
await writeFile(declaration, 'capabilities: []\npackages: {fixture/echo: {version: "1", source: ./agent/package.yaml}}\nentry: fixture/echo\npermissions: []\nlimits: {calls: 4, steps: 8, concurrency: 2, timeout: 10000}\n')
const bundle = await buildAssembly(declaration), artifact = 'sha256:' + createHash('sha256').update(bundle).digest('hex')
await writeFile(bundlePath, bundle)
const source = fileURLToPath(new URL('../../', import.meta.url)), config = join(root, 'pool.json')
await writeFile(config, JSON.stringify({endpoint, root: join(root, 'volumes'), artifacts: {[artifact]: {bundle: bundlePath, directory: source}},
  codeWorkers: 1, storageWorkers: 1, codeQueue: 32, leaseMs: 120000}))
const clockTicks = Number((await promisify(execFile)('getconf', ['CLK_TCK'])).stdout.trim())
const child = spawn(process.execPath, ['composition/serve-pool.ts', config], {cwd: source,
  env: {PATH: process.env.PATH, LANG: 'C.UTF-8'}, stdio: ['ignore', 'pipe', 'pipe']})
const closed = new Promise<number | null>((resolve, reject) => {child.once('error', reject); child.once('close', resolve)})
const ready = Promise.withResolvers<{contract: string; incarnation: string; socket: string}>()
child.once('error', ready.reject)
void closed.catch(() => {})
let stdout = '', errors = ''
child.stdout.on('data', bytes => {stdout += bytes; if (stdout.includes('\n')) {try {ready.resolve(JSON.parse(stdout.split('\n')[0]!))} catch (error) {ready.reject(error)}}})
child.stderr.on('data', bytes => {errors = (errors + bytes).slice(-4096)})
child.once('close', () => ready.reject(new Error('Pool exited before readiness: ' + errors)))
const agent = new Agent({keepAlive: true, maxSockets: 1})
const call = (path: string, value?: object): Promise<any> => new Promise((resolve, reject) => {
  const req = request({socketPath: socket, path, method: value ? 'POST' : 'GET', agent, signal: AbortSignal.timeout(5000),
    headers: {'content-type': 'application/json'}}, response => {
    let body = ''
    response.on('data', bytes => {body += bytes})
    response.once('error', reject)
    response.once('end', () => {try {assert.equal(response.statusCode, 200, body); resolve(JSON.parse(body))} catch (error) {reject(error)}})
  })
  req.once('error', reject); req.end(value ? JSON.stringify(value) : undefined)
})
const sample = async () => {
  const pid = child.pid!, stat = await readFile('/proc/' + pid + '/stat', 'utf8'), fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  const pss = await readFile('/proc/' + pid + '/smaps_rollup', 'utf8')
  assert.equal((await readFile('/proc/' + pid + '/task/' + pid + '/children', 'utf8')).trim(), '', 'No tenant or storage process is part of this control-plane measurement')
  return {ticks: Number(fields[11]) + Number(fields[12]), pssBytes: Number(/^Pss:\s+(\d+)/m.exec(pss)![1]) * 1024}
}
const report: {scope: string; stages: unknown[]} = {scope: 'Real private pool control with accepted preparations. No machine kernel, model, tenant workload or physical hosting density is measured.', stages: []}
let complete = false
try {
  const timeout = setTimeout(() => ready.reject(new Error('Pool readiness deadline')), 15000)
  const description = await ready.promise.finally(() => clearTimeout(timeout))
  assert.equal(description.contract, 'berry-host-pool-v5'); socket = description.socket
  const attached = await call('/attach', {incarnation: description.incarnation, previous: null}), supervisor = attached.supervisor
  let after = 0, prepared = 0
  const contact = async () => {
    const result = await call('/contact', {incarnation: description.incarnation, supervisor, generation: '1', validForMs: 120000, after})
    assert.equal(result.more, false); assert.deepEqual(result.changed, []); after = result.after
  }
  await contact()
  for (const target of targets) {
    while (prepared < target) await call('/prepare', {incarnation: description.incarnation, supervisor, sequence: ++prepared,
      owner: randomUUID(), artifact, volumeId: randomUUID(), token: 'controlled-contact-measurement-' + randomUUID()})
    assert.equal((await call('/')).retained, target)
    for (let i = 0; i < 5; i++) await contact()
    const before = await sample(), began = performance.now(), latencies: number[] = []
    for (let i = 0; i < 100; i++) {const start = performance.now(); await contact(); latencies.push(performance.now() - start)}
    const elapsedMs = performance.now() - began, active = await sample()
    const idleAt = performance.now(); await delay(10000)
    const idleMs = performance.now() - idleAt, idle = await sample()
    latencies.sort((a,b) => a-b)
    const stage = {preparations: target, contacts: 100, elapsedMs, p50Ms: latencies[50], p95Ms: latencies[95], p99Ms: latencies[99],
      processId: child.pid, pssBytes: idle.pssBytes, contactCpuMs: (active.ticks - before.ticks) * 1000 / clockTicks,
      idleMs, idleCpuMs: (idle.ticks - active.ticks) * 1000 / clockTicks, residentKernels: (await call('/residency')).resident}
    report.stages.push(stage)
    await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n'); console.log(JSON.stringify(stage))
  }
  complete = true
} finally {
  agent.destroy()
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
  assert.equal(await closed, 0, errors)
  if (complete) await rm(root, {recursive: true})
}
