import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fork, spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {DatabaseSync} from 'node:sqlite'
import {compose} from '../composition/compose.ts'
import {RuntimeCompatibility} from '../composition/runtime-compatibility.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {FileStorePool} from '../adapters/stores/pool.ts'
import {HostStorage, type StorageRequest} from '../composition/host-storage.ts'
import {History} from '../machine/history/history.ts'
import {address} from '../machine/memory/value.ts'
import {TestClock} from './helpers.ts'
import {ComponentManager, readComponentDescriptor} from '../machine/components.ts'
import {State} from '../machine/history/state.ts'
import {distribution} from '../composition/distribution.ts'

const candidate = address('controlled candidate artifact')

test('the actual candidate probe reads a granted shared namespace without opening its shard or waking its machine', {timeout: 20000}, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-shared-runtime-inspection-')), path = join(directory, 'original.sqlite')
  const pool = new FileStorePool(1, directory, 32, true)
  const original = await History.open(new FileStore(path, {}, pool), () => 'retained-shared-machine')
  const peer = await History.open(new FileStore(join(directory, 'peer.sqlite'), {}, pool), () => 'independent-machine')
  await new State(original).set('user', 'document', 0, {text: 'Retain every word'})
  const revision = original.revision, head = address(original.at(revision - 1))
  await original.close()
  const owner = new HostStorage({open: (path, options) => pool.open(path, {...options, readOnly: true})}, selected => selected === path)
  const admitted = Promise.withResolvers<void>(), proceed = Promise.withResolvers<void>()
  const probe = fork(new URL('../composition/runtime-probe.ts', import.meta.url), ['--shared', path, candidate, head],
    {execArgv: [], stdio: ['ignore', 'pipe', 'pipe', 'ipc']})
  const exited = once(probe, 'exit'), pending = new Set<Promise<void>>()
  let stdout = '', stderr = ''
  probe.stdout!.on('data', bytes => {stdout += bytes})
  probe.stderr!.on('data', bytes => {stderr += bytes})
  probe.on('message', (message: StorageRequest) => {
    const task = (async () => {
      const result = await owner.receive(message)
      if (message.operation === 'open') {admitted.resolve(); await proceed.promise}
      if (probe.connected) await new Promise<void>((resolve, reject) => probe.send(result, error => error ? reject(error) : resolve()))
    })()
    pending.add(task); void task.finally(() => pending.delete(task)).catch(() => {})
  })
  t.after(async () => {
    proceed.resolve()
    if (probe.exitCode === null && probe.signalCode === null) probe.kill('SIGTERM')
    await exited; await Promise.allSettled(pending); await owner.close()
    await peer.close(); await pool.close(); rmSync(directory, {recursive: true, force: true})
  })
  await admitted.promise
  const rival = new FileStore(path, {}, pool)
  try {await assert.rejects(Array.fromAsync(rival.read()), /already owned/)} finally {await rival.close()}
  await peer.commit(peer.revision, [{type: 'peer-continued-during-inspection'}])
  proceed.resolve()
  assert.deepEqual(await exited, [0, null], stderr)
  await Promise.all(pending)
  const receipt = JSON.parse(stdout)
  assert.equal(receipt.update.machineId, 'retained-shared-machine')
  assert.equal(receipt.revision, revision); assert.equal(receipt.head, head)
  assert.equal(receipt.candidate, candidate); assert.equal(receipt.unresolvedCalls, 0)
  const retained = await History.open(new FileStore(path, {}, pool), () => assert.fail('Inspection must retain original data'))
  try {
    assert.equal(retained.revision, revision)
    assert.deepEqual((await new State(retained).get('user', 'document')).value, {text: 'Retain every word'})
  } finally {await retained.close()}
})

test('an explicit component replacement retains the real MCP predecessor and its configuration without an alias', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-runtime-component-upgrade-')), path = join(directory, 'machine.sqlite')
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const predecessor = readComponentDescriptor(JSON.parse(readFileSync(new URL('./fixtures/mcp-component-v4.json', import.meta.url), 'utf8')))
  const current = distribution.types.map(type => type.package), computer = current.find(pkg => pkg.id === 'computer')!
  const replacement = current.find(pkg => pkg.id === 'mcp')!
  assert.notEqual(replacement.revision, predecessor.revision)
  let history = await History.open(new FileStore(path), () => 'retained-component-upgrade')
  const original = new ComponentManager(new State(history), [computer, predecessor])
  await original.select('computer', 0, {package: computer.id, revision: computer.revision, enabled: true})
  const configuration = {servers: [{id: 'documents', transport: 'http', url: 'http://127.0.0.1:45123/mcp', tools: ['read']}]}
  const selection = {package: predecessor.id, revision: predecessor.revision, enabled: true,
    dependencies: {computer: 'computer'}, configuration}
  const selected = await original.select('mcp', 0, selection)
  const retained = Array.from({length: history.revision - history.generation}, (_, index) => history.at(history.generation + index))
  await history.close()
  await assert.rejects(RuntimeCompatibility.open(path), /Candidate cannot retain configured component mcp/)
  history = await History.open(new FileStore(path), () => {throw Error('Must retain the machine')})
  const oldOwner = new ComponentManager(new State(history), [computer, predecessor])
  const disable = {id: 'mcp', version: selected.version, selection: {...selection, enabled: false}}
  const disabled = await oldOwner.applyUpdate(disable, (await oldOwner.reviewUpdate(disable)).review)
  await history.close()
  const staged = await RuntimeCompatibility.open(path)
  await staged.close()
  history = await History.open(new FileStore(path), () => {throw Error('Must retain the machine')})
  const newOwner = new ComponentManager(new State(history), current)
  const change = {id: 'mcp', version: disabled.version, selection: {...selection, revision: replacement.revision}}
  const updated = await newOwner.applyUpdate(change, (await newOwner.reviewUpdate(change)).review)
  assert.equal((await newOwner.plan()).get('mcp')!.available, true)
  assert.deepEqual(updated.selection!.configuration, configuration)
  assert.deepEqual(updated.selection!.dependencies, selected.selection!.dependencies)
  assert.deepEqual(retained.map(commit => history.at(commit.sequence)), retained)
  await history.close()
  const compatible = await RuntimeCompatibility.open(path)
  assert.ok(compatible.inspect(candidate).verified.includes('configured-component-packages'))
  await compatible.close()
})

test('a runtime missing an enabled exact component refuses before changing retained data', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-runtime-package-')), path = join(directory, 'machine.sqlite')
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const history = await History.open(new FileStore(path), () => 'component-update-fixture')
  const components = new ComponentManager(new State(history), [{id: 'unshipped-fixture', revision: '1', dependencies: [], capabilities: ['read_fixture']}])
  await components.select('retained-reader', 0, {package: 'unshipped-fixture', revision: '1', enabled: true})
  await history.close()
  const before = readFileSync(path)
  await assert.rejects(RuntimeCompatibility.open(path), /Candidate cannot retain configured component retained-reader/)
  assert.deepEqual(readFileSync(path), before)
})

test('candidate runtime replays retained data read-only and refuses stale heads without changing bytes', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-runtime-inspection-')), path = join(directory, 'machine.sqlite')
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  const machine = await compose(path, [{id: 'main', version: '1', definition: {name: 'main', description: 'Controlled step'},
    step: () => ({state: 'Original state', consume: [], calls: [], result: {status: 'completed', content: 'Original outcome'}})}], 1, {clock: new TestClock()})
  await machine.state!.set('user', 'document', 0, {text: 'Retain every word'})
  const execution = await machine.start('main', undefined, [], {calls: 1, steps: 2, concurrency: 1, deadline: 10000})
  await machine.run(execution)
  // The candidate's wall clock is later than this unfinished execution's
  // deadline. Inspection must not perform ordinary recovery or cancel it.
  await machine.start('main', undefined, [], {calls: 1, steps: 2, concurrency: 1, deadline: 10000})
  const id = machine.id, generation = machine.generation, revision = machine.revision
  await assert.rejects(RuntimeCompatibility.open(path), /locked/)
  await machine.close()
  const bytes = readFileSync(path), names = readdirSync(directory)
  const reader = await RuntimeCompatibility.open(path)
  try {
    await assert.rejects(compose(path, [], 1), /locked/, 'The candidate retains its read transaction until installation releases it')
    const receipt = reader.inspect(candidate)
    assert.equal(receipt.update.machineId, id)
    assert.equal(receipt.update.generation, generation)
    assert.equal(receipt.revision, revision)
    assert.equal(receipt.pendingExecutions, 1)
    assert.equal(receipt.unresolvedCalls, 0)
    assert.equal(receipt.update.activation, 'restart')
    assert.deepEqual(reader.inspect(candidate, receipt.head), receipt)
    assert.throws(() => reader.inspect(candidate, address('another head')), /machine changed/)
    assert.throws(() => reader.inspect('latest'), /exact candidate artifact/)
  } finally {await reader.close()}
  assert.deepEqual(readFileSync(path), bytes)
  assert.deepEqual(readdirSync(directory), names)
  const probe = spawnSync(process.execPath, ['composition/runtime-probe.ts', path, candidate], {encoding: 'utf8', timeout: 10000})
  assert.equal(probe.status, 0, probe.stderr)
  assert.equal(JSON.parse(probe.stdout).revision, revision)
  assert.deepEqual(readFileSync(path), bytes, 'The executable probe must have the same no-write guarantee')
})

test('read-only Store refuses every mutation and never creates an absent database', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-runtime-readonly-')), path = join(directory, 'machine.sqlite')
  t.after(() => rmSync(directory, {recursive: true, force: true}))
  await assert.rejects(RuntimeCompatibility.open(path))
  assert.equal(existsSync(path), false)
  const history = await History.open(new FileStore(path), () => 'read-only-fixture')
  await history.close()
  const before = readFileSync(path), store = new FileStore(path, {readOnly: true})
  try {
    await assert.rejects(store.append(1, '{}'), /read-only/)
    await assert.rejects(store.reset(1, '{}'), /read-only/)
    await assert.rejects(store.initialize([{sequence: 1, record: '{}'}]), /read-only/)
  } finally {await store.close()}
  assert.deepEqual(readFileSync(path), before)
})

test('future formats, malformed records and foreign files are refused without repair or replacement', async t => {
  for (const kind of ['future', 'record', 'foreign', 'empty', 'execution'] as const) await t.test(kind, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'berry-runtime-refusal-')), path = join(directory, 'machine.sqlite')
    try {
      if (kind === 'foreign') writeFileSync(path, 'A user file, not a Berry database')
      else if (kind === 'empty') writeFileSync(path, '')
      else {
        const history = await History.open(new FileStore(path), () => 'incompatible-fixture')
        if (kind === 'execution') await history.commit(history.revision, [{type: 'execution.started', executionId: 'malformed'}])
        await history.close()
        const db = new DatabaseSync(path)
        try {
          if (kind === 'future') db.exec('PRAGMA user_version=999')
          else if (kind === 'record') db.exec("UPDATE commits SET envelope='{}'")
        } finally {db.close()}
      }
      const bytes = readFileSync(path), names = readdirSync(directory)
      await assert.rejects(RuntimeCompatibility.open(path))
      assert.deepEqual(readFileSync(path), bytes)
      assert.deepEqual(readdirSync(directory), names)
    } finally {rmSync(directory, {recursive: true, force: true})}
  })
})
