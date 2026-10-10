import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {compose} from '../composition/compose.ts'
import {RuntimeCompatibility} from '../composition/runtime-compatibility.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {History} from '../machine/history/history.ts'
import {address} from '../machine/memory/value.ts'
import {TestClock} from './helpers.ts'
import {ComponentManager} from '../machine/components.ts'
import {State} from '../machine/history/state.ts'

const candidate = address('controlled candidate artifact')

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
          else if (kind === 'record') db.exec("UPDATE commits SET record='{}'")
        } finally {db.close()}
      }
      const bytes = readFileSync(path), names = readdirSync(directory)
      await assert.rejects(RuntimeCompatibility.open(path))
      assert.deepEqual(readFileSync(path), bytes)
      assert.deepEqual(readdirSync(directory), names)
    } finally {rmSync(directory, {recursive: true, force: true})}
  })
})
