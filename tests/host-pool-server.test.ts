import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {request as httpRequest} from 'node:http'
import {mkdtemp, mkdir, writeFile, readFile, rm, lstat, symlink} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID, createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {HostPoolServer} from '../composition/host-pool-server.ts'
import {buildAssembly} from '../composition/assembly.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {FileStorePool} from '../adapters/stores/pool.ts'
import {Memory} from '../machine/memory/memory.ts'
import {exportBundle} from '../machine/memory/bundle.ts'

async function retained(root: string, path: string) {
  const pool = new FileStorePool(1, root), store = new FileStore(path, {}, pool)
  try {assert.ok((await Array.fromAsync(store.read())).length > 0)}
  finally {await store.close(); await pool.close()}
}

function request(socketPath: string, path: string, body?: unknown, lost = false): Promise<{status: number; body: any}> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({socketPath, path, method: body === undefined ? 'GET' : 'POST',
      headers: {'content-type': 'application/json'}, signal: AbortSignal.timeout(10_000)}, response => {
      if (lost) {response.destroy(); resolve({status: response.statusCode!, body: undefined}); return}
      let text = ''
      response.on('data', bytes => {text += bytes})
      response.once('end', () => {
        try {resolve({status: response.statusCode!, body: JSON.parse(text)})} catch (error) {reject(error)}
      })
      response.once('error', reject)
    })
    req.once('error', reject)
    req.end(body === undefined ? undefined : JSON.stringify(body))
  })
}

async function fixture(t: TestContext, bundleOverride?: Uint8Array, leaseMs?: number) {
  const root = await mkdtemp(join(tmpdir(), 'berry-pool-control-')), source = join(root, 'echo')
  const owned: (() => Promise<void>)[] = []
  t.after(async () => {
    try {for (const close of owned.reverse()) await close()}
    finally {await rm(root, {recursive: true, force: true})}
  })
  await mkdir(source)
  await writeFile(join(source, 'package.yaml'), 'kind: agent\nname: test/echo\nversion: "1"\ntitle: Echo\ndescription: Retain the supplied input.\nentry: echo\n')
  await writeFile(join(source, 'echo.md'), '---\nname: echo\ndescription: Return the supplied input.\nlanguage: javascript\ninput: {type: string}\noutput: {type: string}\n---\nexport default input => input\n')
  const declaration = join(root, 'assembly.yaml')
  await writeFile(declaration, 'capabilities: []\npackages: {test/echo: {version: "1", source: ./echo/package.yaml}}\nentry: test/echo\npermissions: []\nlimits: {calls: 4, steps: 8, concurrency: 2, timeout: 10000}\n')
  const bundle = bundleOverride ?? await buildAssembly(declaration)
  const artifact = 'sha256:' + createHash('sha256').update(bundle).digest('hex'), directory = fileURLToPath(new URL('../', import.meta.url))
  const options = {root, artifacts: new Map([[artifact, {bundle, directory}]]), codeWorkers: 1, codeQueue: 32, components: {environment: {}}, ...(leaseMs ? {leaseMs} : {})}
  const pool = new HostPoolServer(options), socket = join(root, 'control.sock')
  owned.push(() => pool.close().catch(() => {}))
  await pool.listen(socket)
  let supervisor: string
  const call = (path: string, body?: unknown, lost = false) => request(socket, path,
    body === undefined || path === '/attach' ? body : {supervisor, ...body as object}, lost)
  supervisor = (await call('/attach', {incarnation: pool.incarnation, previous: null})).body.supervisor
  const contact = (generation = '1', selected = supervisor, after = 0) => call('/contact', {incarnation: pool.incarnation, supervisor: selected,
    generation, validForMs: leaseMs ?? 30000, after})
  assert.equal((await contact()).status, 200)
  const prepare = async (sequence: number) => {
    const volumeId = randomUUID()
    for (const part of ['', 'workspace', 'state', 'home']) await mkdir(join(root, volumeId, part), {recursive: true})
    const input = {incarnation: pool.incarnation, owner: randomUUID(), artifact, sequence, volumeId, token: randomUUID()}
    const result = await call('/prepare', input)
    assert.equal(result.status, 200, JSON.stringify(result.body))
    const identity = {incarnation: pool.incarnation, sequence, id: result.body.id}
    return {input, identity, result: result.body, path: join(root, volumeId, 'state', 'machine.sqlite')}
  }
  return {root, socket, pool, supervisor, options, artifact, bundle, directory, call, contact, prepare, own: (close: () => Promise<void>) => owned.push(close)}
}

async function observed(t: TestContext, call: Awaited<ReturnType<typeof fixture>>['call'], identity: unknown, until: (value: any) => boolean) {
  const signal = AbortSignal.any([t.signal, AbortSignal.timeout(20_000)])
  for (;;) {
    signal.throwIfAborted()
    const result = await call('/observe', identity)
    assert.equal(result.status, 200, JSON.stringify(result.body))
    if (until(result.body)) return result.body
    await delay(10, undefined, {signal})
  }
}

async function machine(url: string, token: string, path = '/machine', body?: unknown) {
  const result = await fetch(url + path, {method: body === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(5000),
    headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'},
    ...(body === undefined ? {} : {body: JSON.stringify(body)})})
  return {status: result.status, body: await result.json() as any}
}

test('an expired preparation cannot be revived by later pool contact', async t => {
  const f = await fixture(t, undefined, 150), volumeId = randomUUID()
  const prepared = await f.call('/prepare', {incarnation: f.pool.incarnation, owner: randomUUID(), artifact: f.artifact, sequence: 1, volumeId, token: randomUUID()})
  assert.equal(prepared.status, 200)
  assert.equal((await lstat(join(f.root, volumeId, 'workspace'))).isDirectory(), true)
  const identity = {incarnation: f.pool.incarnation, sequence: 1, id: prepared.body.id}
  await delay(200)
  await f.contact()
  const late = await f.call('/observe', identity)
  assert.equal(late.body.release, 'confirmed')
  assert.equal(late.body.stopping, true)
  assert.equal(late.body.remainingMs, 0)
  assert.equal((await f.call('/start', identity)).status, 409)
  await assert.rejects(readFile(join(f.root, volumeId, 'state', 'machine.sqlite')), {code: 'ENOENT'})
})

test('one shared contact keeps both machines alive and expiry joins both original writers', async t => {
  const f = await fixture(t, undefined, 2500), first = await f.prepare(1), second = await f.prepare(2)
  await Promise.all([f.call('/start', first.identity), f.call('/start', second.identity)])
  const renewal = setInterval(() => {void f.contact()}, 100)
  t.after(() => clearInterval(renewal))
  const b = await observed(t, f.call, second.identity, value => value.phase === 'running')
  await delay(2600)
  assert.equal((await f.call('/observe', first.identity)).body.stopping, false)
  assert.equal((await machine(b.endpoint.url, second.input.token)).status, 200)
  clearInterval(renewal)
  const closed = await observed(t, f.call, first.identity, value => value.release === 'confirmed')
  assert.equal(closed.stopping, true)
  await observed(t, f.call, second.identity, value => value.release === 'confirmed')
  await f.contact('2')
  const repeated = await f.call('/start', first.identity)
  assert.equal(repeated.body.stopping, true)
  assert.equal(repeated.body.release, 'confirmed')
  assert.equal(repeated.body.endpoint, undefined)
  assert.equal((await f.call('/residency')).body.machines, 0)
  await f.pool.close()
  await retained(f.root, first.path)
})

test('unstarted reservations expire independently while normal pool contact avoids inventory scans', async t => {
  const f = await fixture(t, undefined, 1000)
  let inventory: Map<unknown, {stopping: boolean}> | undefined
  const set = Map.prototype.set
  const capture = t.mock.method(Map.prototype, 'set', function(this: Map<unknown, any>, key: unknown, value: unknown) {
    if (value && typeof value === 'object' && 'deadline' in value && 'digest' in value && 'start' in value) inventory = this
    return set.call(this, key, value)
  })
  const first = await f.prepare(1)
  capture.mock.restore()
  assert.ok(inventory)
  const scan = t.mock.method(inventory, 'values', () => {throw new Error('Expiry performed a full inventory scan')})
  try {
    await delay(600)
    assert.equal((await f.contact()).status, 200)
    const second = await f.prepare(2)
    await delay(600)
    assert.equal(inventory.get(first.identity.sequence)!.stopping, true, 'Expiry must happen without an incoming request')
    assert.equal(inventory.get(second.identity.sequence)!.stopping, false, 'The later reservation retains its own original deadline')
  } finally {scan.mock.restore()}
})

test('private pool control prepares without execution and starts two real machines with distinct authority', async t => {
  const f = await fixture(t), first = await f.prepare(1), second = await f.prepare(2)
  assert.equal((await lstat(f.socket)).mode & 0o777, 0o600)
  assert.equal(first.result.phase, 'prepared')
  assert.equal(first.result.ready, undefined)
  await assert.rejects(readFile(first.path), {code: 'ENOENT'})
  const {remainingMs, ...repeated} = (await f.call('/prepare', first.input)).body
  const {remainingMs: originalRemaining, ...originalPreparation} = first.result
  assert.deepEqual(repeated, originalPreparation)
  assert.ok(remainingMs > 0 && remainingMs <= originalRemaining, 'Repeated preparation cannot extend its lease')
  assert.equal((await f.call('/prepare', {...first.input, token: randomUUID()})).status, 409)
  await Promise.all([f.call('/start', first.identity), f.call('/start', second.identity)])
  const [a, b] = await Promise.all([first, second].map(item => observed(t, f.call, item.identity, value => value.phase === 'running')))
  assert.notEqual(a.endpoint.machineId, b.endpoint.machineId)
  assert.deepEqual(a.ready, {contract: 'berry-host-pool-ready-v1', machineId: a.endpoint.machineId})
  assert.deepEqual(b.ready, {contract: 'berry-host-pool-ready-v1', machineId: b.endpoint.machineId})
  assert.equal((await machine(b.endpoint.url, first.input.token)).status, 401)
  const receipt = await machine(a.endpoint.url, first.input.token, '/executions', {requestId: 'accepted', input: 'private result'})
  assert.equal(receipt.status, 202)
  assert.equal((await machine(b.endpoint.url, second.input.token, '/executions/' + encodeURIComponent(receipt.body.executionId))).status, 404)
  assert.equal((await f.call('/close', first.identity)).status, 200)
  const closed = await observed(t, f.call, first.identity, value => value.release === 'confirmed')
  assert.equal(closed.endpoint, undefined)
  assert.equal(closed.ready, undefined)
  assert.equal((await machine(b.endpoint.url, second.input.token)).body.machineId, b.endpoint.machineId)
  assert.equal((await f.call('/start', first.identity)).body.release, 'confirmed')
  assert.equal((await fetch(a.endpoint.url + '/machine', {signal: AbortSignal.timeout(2000)})).status, 404)
  assert.equal((await f.call('/acknowledge', first.identity)).status, 200)
  assert.equal((await f.call('/prepare', first.input)).status, 410)
  assert.equal((await f.call('/observe', first.identity)).status, 410)
  await f.pool.close()
  await retained(f.root, first.path)
})

test('pool contact retains paged change hints after reply loss and fences every predecessor command', async t => {
  const f = await fixture(t), owners: string[] = []
  let first: Awaited<ReturnType<typeof f.prepare>> | undefined
  for (let sequence = 1; sequence <= 250; sequence++) {
    const prepared = await f.prepare(sequence)
    first ??= prepared; owners.push(prepared.input.owner)
  }
  const attachments = await Promise.all([1,2].map(() => f.call('/attach', {incarnation: f.pool.incarnation, previous: f.supervisor})))
  assert.equal(attachments.filter(value => value.status === 200).length, 1)
  assert.equal(attachments.filter(value => value.status === 409).length, 1)
  const supervisor = attachments.find(value => value.status === 200)!.body.supervisor
  assert.notEqual(supervisor, f.supervisor)
  const input = {incarnation: f.pool.incarnation, supervisor, generation: '1', validForMs: 30000, after: 0}
  await f.call('/contact', input, true)
  let page = await f.call('/contact', input)
  assert.equal(page.status, 200)
  assert.equal(page.body.changed.length, 100)
  assert.equal(page.body.more, true)
  const received: string[] = []
  for (;;) {
    received.push(...page.body.changed)
    if (!page.body.more) break
    page = await f.call('/contact', {...input, after: page.body.after})
    assert.equal(page.status, 200)
  }
  assert.deepEqual(received, owners)
  const quiet = await f.call('/contact', {...input, after: page.body.after})
  assert.deepEqual(quiet.body.changed, [])
  assert.equal((await f.call('/start', first!.identity)).status, 409)
  const retained = await f.call('/prepare', {...first!.input, supervisor})
  assert.equal(retained.status, 200)
  assert.equal(retained.body.id, first!.identity.id)
  assert.equal((await f.call('/contact', {...input, generation: '2', after: quiet.body.after})).status, 200)
  assert.equal((await f.call('/contact', {...input, after: quiet.body.after})).status, 409)
  assert.equal((await f.call('/start', {...first!.identity, supervisor})).status, 409)
  assert.equal((await f.call('/observe', {...first!.identity, supervisor})).body.release, 'confirmed')
})

test('a candidate runs its own worker against the shared journal while the predecessor keeps serving its neighbor', {timeout: 30000}, async t => {
  const f = await fixture(t), first = await f.prepare(1), peer = await f.prepare(2)
  await Promise.all([f.call('/start', first.identity), f.call('/start', peer.identity)])
  const before = await observed(t, f.call, first.identity, value => value.phase === 'running')
  const neighbor = await observed(t, f.call, peer.identity, value => value.phase === 'running')
  const input = {requestId: 'retained-across-runtime-version', input: 'original shared content'}
  const receipt = await machine(before.endpoint.url, first.input.token, '/executions', input)
  assert.equal(receipt.status, 202)
  const outcome = '/executions/' + encodeURIComponent(receipt.body.executionId)
  for (;;) {
    const result = await machine(before.endpoint.url, first.input.token, outcome)
    if (result.body.outcome) {assert.equal(result.body.outcome.content, input.input); break}
    t.signal.throwIfAborted(); await delay(10)
  }
  const directory = join(f.root, 'candidate-source'), marker = join(f.root, 'candidate-starts')
  await mkdir(join(directory, 'composition'), {recursive: true})
  await writeFile(join(directory, 'composition/host-pool-worker.ts'),
    'import ' + JSON.stringify(new URL('../composition/host-pool-worker.ts', import.meta.url).href) + ';\n'
    + 'import {appendFileSync} from "node:fs"; appendFileSync(' + JSON.stringify(marker) + ', String(process.pid) + "\\n");\n')
  const gate = join(f.root, 'allow-inspection'), inspected = join(f.root, 'inspected')
  await writeFile(join(directory, 'composition/runtime-probe.ts'),
    'import {existsSync,appendFileSync} from "node:fs";\n'
    + 'while(!existsSync(' + JSON.stringify(gate) + ')) await new Promise(resolve=>setTimeout(resolve,10));\n'
    + 'await import(' + JSON.stringify(new URL('../composition/runtime-probe.ts', import.meta.url).href) + ');\n'
    + 'appendFileSync(' + JSON.stringify(inspected) + ', "one\\n");\n')
  const candidate = 'sha256:' + createHash('sha256').update('candidate-runtime-source').digest('hex')
  f.pool.configure(new Map([[candidate, {bundle: f.bundle, directory}]]))
  assert.equal((await f.call('/prepare', first.input)).status, 200, 'Withdrawal cannot replace an accepted preparation')
  assert.equal((await f.call('/prepare', {...first.input, sequence: 3})).status, 409, 'A withdrawn source admits no new machine')
  assert.throws(() => f.pool.configure(new Map([[candidate, {bundle: f.bundle, directory: f.directory}]])), /cannot change/)
  const inspection = {...first.identity, updateId: randomUUID(), candidate}
  assert.equal((await f.call('/inspect', inspection)).status, 409, 'A running writer cannot be inspected')
  await f.call('/close', first.identity)
  await observed(t, f.call, first.identity, value => value.release === 'confirmed')
  await f.call('/inspect', inspection, true)
  assert.equal((await f.call('/acknowledge', first.identity)).status, 409, 'A pending candidate retains its original release receipt')
  assert.equal((await f.call('/inspect', {...inspection, updateId: randomUUID()})).status, 409)
  assert.equal((await machine(neighbor.endpoint.url, peer.input.token)).status, 200)
  await writeFile(gate, 'continue')
  const checked = await observed(t, f.call, first.identity, value => value.inspection?.phase === 'closed')
  assert.equal(checked.inspection.result.status, 'records-compatible')
  assert.equal(checked.inspection.result.inspection.update.machineId, before.endpoint.machineId)
  assert.deepEqual((await f.call('/inspect', inspection)).body.inspection, checked.inspection)
  assert.equal((await readFile(inspected, 'utf8')).trim(), 'one', 'A lost reply and retry cannot run another candidate')
  await f.call('/acknowledge', first.identity)
  const next = await f.call('/prepare', {...first.input, artifact: candidate, sequence: 3})
  assert.equal(next.status, 200)
  const identity = {incarnation: f.pool.incarnation, sequence: 3, id: next.body.id}
  await f.call('/start', identity)
  const after = await observed(t, f.call, identity, value => value.phase === 'running')
  assert.equal(after.artifact, candidate); assert.equal(after.endpoint.machineId, before.endpoint.machineId)
  assert.equal((await readFile(marker, 'utf8')).trim().split('\n').length, 1, 'The candidate worker entry actually ran')
  assert.deepEqual((await machine(after.endpoint.url, first.input.token, '/executions', input)).body, receipt.body)
  assert.equal((await machine(after.endpoint.url, first.input.token, outcome)).body.outcome.content, input.input)
  assert.equal((await machine(neighbor.endpoint.url, peer.input.token)).status, 200)
})

test('cancelling an accepted candidate joins its process and read-only grant before collecting release', {timeout: 15000}, async t => {
  const f = await fixture(t), first = await f.prepare(1)
  await f.call('/start', first.identity)
  await observed(t, f.call, first.identity, value => value.phase === 'running')
  const directory = join(f.root, 'waiting-candidate'), marker = join(f.root, 'candidate-started')
  await mkdir(join(directory, 'composition'), {recursive: true})
  await writeFile(join(directory, 'composition/runtime-probe.ts'),
    'import {writeFileSync} from "node:fs";\n'
    + 'import {HostStorageClient} from ' + JSON.stringify(new URL('../composition/host-storage.ts', import.meta.url).href) + ';\n'
    + 'import {FileStore} from ' + JSON.stringify(new URL('../adapters/stores/file.ts', import.meta.url).href) + ';\n'
    + 'const owner=new HostStorageClient(message=>process.send(message));process.on("message",message=>owner.receive(message));\n'
    + 'const store=new FileStore(process.argv[3],{readOnly:true},owner);await Array.fromAsync(store.read());\n'
    + 'let refused=false;try{await store.checkpoint("inspection-cancel-writer",{unexpected:true})}catch(error){refused=/read-only/.test(error.message)}\n'
    + 'if(!refused)throw Error("Candidate acquired write access");writeFileSync(' + JSON.stringify(marker) + ', "started");\n'
    + 'await new Promise(resolve=>setTimeout(resolve,60000));\n')
  const candidate = 'sha256:' + 'e'.repeat(64)
  f.pool.configure(new Map([...f.options.artifacts, [candidate, {bundle: f.bundle, directory}]]))
  await f.call('/close', first.identity)
  await observed(t, f.call, first.identity, value => value.release === 'confirmed')
  const input = {...first.identity, updateId: randomUUID(), candidate}
  await f.call('/inspect', input)
  for (;;) {
    if (await readFile(marker, 'utf8').catch(() => '') === 'started') break
    t.signal.throwIfAborted(); await delay(10)
  }
  await f.call('/inspect', {...input, cancelled: true})
  const closed = await observed(t, f.call, first.identity, value => value.inspection?.phase === 'closed')
  assert.deepEqual(closed.inspection.result, {status: 'refused', reason: 'update_cancelled'})
  assert.equal((await f.call('/acknowledge', first.identity)).status, 200)
  const next = await f.call('/prepare', {...first.input, sequence: 2})
  const identity = {incarnation: f.pool.incarnation, sequence: 2, id: next.body.id}
  await f.call('/start', identity)
  await observed(t, f.call, identity, value => value.phase === 'running')
})

test('lost replies, concurrent repeats and stale identities cannot dispatch a second activation', async t => {
  const f = await fixture(t), first = await f.prepare(1)
  assert.equal((await f.call('/start', {...first.identity, incarnation: randomUUID()})).status, 409)
  assert.equal((await f.call('/start', {...first.identity, id: randomUUID()})).status, 409)
  await f.call('/start', first.identity, true)
  const ready = await observed(t, f.call, first.identity, value => value.phase === 'running')
  const receipts = await Promise.all(Array.from({length: 8}, () => f.call('/start', first.identity)))
  for (const receipt of receipts) assert.equal(receipt.body.endpoint.machineId, ready.endpoint.machineId)
  assert.equal((await f.call('/acknowledge', first.identity)).status, 409)
  await f.call('/close', first.identity, true)
  await observed(t, f.call, first.identity, value => value.release === 'confirmed')
  await f.call('/acknowledge', first.identity, true)
  assert.equal((await f.call('/start', first.identity)).status, 410)
  const next = await f.prepare(2)
  assert.notEqual(next.identity.id, first.identity.id)
  assert.equal((await f.call('/close', {...next.identity, id: first.identity.id})).status, 409)
  assert.equal((await f.call('/observe', next.identity)).body.phase, 'prepared')
})

test('receipt collection prevents delayed starts or prepares from resurrecting retired machines', async t => {
  const f = await fixture(t), first = await f.prepare(1)
  await f.call('/close', first.identity)
  assert.equal((await f.call('/start', first.identity)).status, 409)
  await f.call('/acknowledge', first.identity)
  const next = await f.prepare(3)
  assert.equal((await f.call('/prepare', {...first.input, sequence: 2})).status, 410)
  assert.equal((await f.call('/start', first.identity)).status, 410)
  assert.equal((await f.call('/')).body.retained, 1)
  assert.equal((await f.call('/observe', next.identity)).body.phase, 'prepared')
})

test('a malformed distribution is refused before the pool can acquire storage or accept preparations', async t => {
  await assert.rejects(fixture(t, new Uint8Array([1, 2, 3])), /Incomplete canonical bundle/)
})

test('an unconfirmed assembly failure retains its receipt and cannot certify storage release', async t => {
  // The source passes structural validation; failure occurs only after the
  // activation starts opening the supplied storage and machine components.
  const memory = new Memory(), root = memory.put({implementation: 'assembly-v1', packages: [], capabilities: ['missing-entry'],
    entry: 'missing-entry', permissions: [], limits: {calls: 4, steps: 8, concurrency: 2, timeout: 10000}})
  const f = await fixture(t, exportBundle(memory, root)), first = await f.prepare(1)
  await f.call('/start', first.identity)
  const failed = await observed(t, f.call, first.identity, value => value.release === 'unconfirmed')
  assert.equal(failed.phase, 'failed')
  await f.call('/close', first.identity)
  assert.equal((await f.call('/acknowledge', first.identity)).status, 409)
  const retained = await f.call('/observe', first.identity)
  assert.equal(retained.body.release, 'unconfirmed')
  const peer = await f.prepare(2)
  assert.equal(peer.result.phase, 'prepared', 'An uncertain namespace does not reserve a process for unrelated machines')
  await assert.rejects(f.pool.close(), /shutdown is unconfirmed/)
})

test('pool control rejects path escapes, oversized input, changed intent and existing socket ownership', async t => {
  const f = await fixture(t), first = await f.prepare(1)
  assert.equal((await f.call('/prepare', {...first.input, sequence: 2, volumeId: '../elsewhere'})).status, 400)
  assert.equal((await f.call('/prepare', {...first.input, sequence: 2, account: {}})).status, 400)
  assert.equal((await f.call('/prepare', {...first.input, sequence: 2, padding: 'x'.repeat(20_000)})).status, 413)
  assert.equal((await f.call('/start', {...first.identity, token: 'unexpected'})).status, 400)
  const volumeId = randomUUID()
  await symlink(join(f.root, first.input.volumeId), join(f.root, volumeId))
  assert.equal((await f.call('/prepare', {...first.input, sequence: 2, volumeId})).status, 409)
  const rival = new HostPoolServer(f.options)
  f.own(() => rival.close())
  await assert.rejects(rival.listen(f.socket), {code: 'EADDRINUSE'})
  await rival.close()
  assert.equal((await f.call('/')).body.incarnation, f.pool.incarnation)
})

test('the published pool process rejects the previous incarnation after SIGKILL and restores original machine History', async t => {
  const f = await fixture(t), first = await f.prepare(1), bundle = join(f.root, 'machine.bundle')
  await writeFile(bundle, f.bundle)
  await f.pool.close()
  const launch = async () => {
    const endpoint = join(f.root, randomUUID() + '.endpoint'), config = join(f.root, randomUUID() + '.json')
    await writeFile(config, JSON.stringify({root: f.root, artifacts: {[f.artifact]: {bundle, directory: f.directory}}, endpoint, codeWorkers: 1, codeQueue: 32,
      sandbox: join(f.root, 'sandbox.sock')}))
    const child = spawn(process.execPath, [fileURLToPath(new URL('../composition/serve-pool.ts', import.meta.url)), config],
      {stdio: ['ignore', 'pipe', 'pipe'], env: {PATH: process.env.PATH}})
    const closed = once(child, 'close'), ready = Promise.withResolvers<any>()
    let output = '', errors = ''
    child.stdout.on('data', data => {
      output += data
      if (output.includes('\n')) {
        try {ready.resolve(JSON.parse(output.split('\n')[0]!))} catch (error) {ready.reject(error)}
      }
    })
    child.stderr.on('data', data => {errors = (errors + data).slice(-4096)})
    child.once('error', ready.reject)
    child.once('close', () => ready.reject(new Error('Pool process stopped: ' + errors)))
    f.own(async () => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); await closed})
    const timer = setTimeout(() => ready.reject(new Error('Pool startup timed out: ' + errors)), 20_000)
    const description = await ready.promise.finally(() => clearTimeout(timer)), socket = description.socket
    let supervisor: string
    const call = (path: string, body?: unknown, lost = false) => request(socket, path,
      body === undefined || path === '/attach' ? body : {supervisor, ...body as object}, lost)
    supervisor = (await call('/attach', {incarnation: description.incarnation, previous: null})).body.supervisor
    assert.equal((await call('/contact', {incarnation: description.incarnation, supervisor, generation: '1', validForMs: 30000, after: 0})).status, 200)
    const input = {...first.input, incarnation: description.incarnation}
    const prepared = await call('/prepare', input)
    assert.equal(prepared.status, 200, JSON.stringify(prepared.body))
    const identity = {incarnation: description.incarnation, sequence: input.sequence, id: prepared.body.id}
    await call('/start', identity)
    const started = await observed(t, call, identity, value => value.phase === 'running')
    return {child, closed, socket, config, call, identity, started}
  }
  const original = await launch()
  const extraArtifact = 'sha256:' + createHash('sha256').update('admitted-after-reload').digest('hex')
  const updated = JSON.parse(await readFile(original.config, 'utf8'))
  updated.artifacts[extraArtifact] = updated.artifacts[f.artifact]
  await writeFile(original.config, JSON.stringify(updated))
  original.child.kill('SIGHUP')
  const reloadDeadline = Date.now() + 10000
  for (;;) {
    const status = (await original.call('/')).body
    assert.equal(status.incarnation, original.identity.incarnation)
    if (status.artifacts.includes(extraArtifact)) break
    assert.ok(Date.now() < reloadDeadline, 'Published pool did not admit the updated source set'); await delay(10)
  }
  const requestBody = {requestId: 'retained-before-kill', input: 'original private value'}
  const receipt = await machine(original.started.endpoint.url, first.input.token, '/executions', requestBody)
  assert.equal(receipt.status, 202)
  const outcomePath = '/executions/' + encodeURIComponent(receipt.body.executionId)
  const deadline = AbortSignal.any([t.signal, AbortSignal.timeout(10_000)])
  let originalOutcome: any
  do {
    deadline.throwIfAborted()
    originalOutcome = (await machine(original.started.endpoint.url, first.input.token, outcomePath)).body
    if (!originalOutcome.outcome) await delay(10, undefined, {signal: deadline})
  } while (!originalOutcome.outcome)
  assert.equal(originalOutcome.outcome.content, requestBody.input)
  original.child.kill('SIGKILL')
  await original.closed
  const replacement = await launch()
  assert.notEqual(replacement.identity.incarnation, original.identity.incarnation)
  assert.equal((await replacement.call('/start', original.identity)).status, 409)
  assert.equal(replacement.started.endpoint.machineId, original.started.endpoint.machineId)
  assert.deepEqual((await machine(replacement.started.endpoint.url, first.input.token, '/executions', requestBody)).body, receipt.body)
  assert.deepEqual((await machine(replacement.started.endpoint.url, first.input.token, outcomePath)).body, originalOutcome)
  replacement.child.kill('SIGTERM')
  assert.deepEqual(await replacement.closed, [0, null])
  await assert.rejects(lstat(replacement.socket), {code: 'ENOENT'})
  await retained(f.root, first.path)
})
