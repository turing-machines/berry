import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, writeFile, rm, symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ProcessOwners, type OwnerIdentity, type OwnerJournal} from '../components/computer/owner.ts'
import {History} from '../machine/history/history.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {address} from '../machine/memory/value.ts'
import {Reset} from '../composition/reset.ts'
import {TestClock} from './helpers.ts'

test('process inspection and reset agree on original completion evidence', async t => {
  const cases: Record<string, (directory: string, identity: OwnerIdentity, journal: OwnerJournal) => Promise<void>> = {
    version: async (directory, _identity, journal) => {await writeFile(join(directory, 'journal.json'), JSON.stringify({...journal, version: 'different'}))},
    token: async (directory, _identity, journal) => {await writeFile(join(directory, 'journal.json'), JSON.stringify({...journal, token: 'b'.repeat(64)}))},
    missing: async directory => {await rm(join(directory, 'journal.json'))},
    oversized: async directory => {await writeFile(join(directory, 'journal.json'), ' '.repeat(8 * 1024 * 1024 + 1))},
    symlink: async directory => {
      await writeFile(join(directory, 'elsewhere.json'), await readFile(join(directory, 'journal.json')))
      await rm(join(directory, 'journal.json'))
      await symlink(join(directory, 'elsewhere.json'), join(directory, 'journal.json'))
    },
    incomplete: async (directory, _identity, journal) => {await writeFile(join(directory, 'journal.json'), JSON.stringify({...journal, finished: false}))},
    cleanup: async (directory, _identity, journal) => {await writeFile(join(directory, 'journal.json'), JSON.stringify({...journal, cleanupFailure: 'Unconfirmed child process'}))},
    unknown: async (directory, _identity, journal) => {await writeFile(join(directory, 'journal.json'), JSON.stringify({...journal, observation: {...journal.observation, state: 'unknown'}}))},
    format: async (directory, _identity, journal) => {await writeFile(join(directory, 'journal.json'), JSON.stringify({...journal, finished: 'yes'}))},
    identity: async (directory, identity) => {await writeFile(join(directory, 'owner.json'), JSON.stringify({...identity, token: 'invalid'}))},
    field: async (directory, _identity, journal) => {await writeFile(join(directory, 'journal.json'), JSON.stringify({...journal, newFormat: 2}))},
    admitting: async directory => {await mkdir(join(directory, 'starting'), {mode: 0o700})},
  }
  for (const [name, corrupt] of Object.entries(cases)) await t.test(name, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'berry-process-evidence-')), state = join(directory, 'machine.sqlite')
    t.after(() => rm(directory, {recursive: true, force: true}))
    const history = await History.open(new FileStore(state), () => 'evidence-reset')
    await history.commit(history.revision, [{type: 'fixture'}], ['retained evidence'])
    const revision = history.revision
    await history.close()
    const root = state + '.processes', owner = join(root, address('original').slice(7))
    await mkdir(owner, {recursive: true, mode: 0o700})
    const identity: OwnerIdentity = {version: 'original', token: 'a'.repeat(64), context: {cwd: directory, deadline: null}}
    const journal: OwnerJournal = {version: identity.version, token: identity.token, offset: 0, pages: [], finished: true,
      observation: {stdout: 'original output', stderr: '', cursor: 0, more: false, state: 'exited', exitCode: 0, signal: null, timedOut: false, truncated: false}}
    const save = async () => {
      await writeFile(join(owner, 'owner.json'), JSON.stringify(identity))
      await writeFile(join(owner, 'journal.json'), JSON.stringify(journal))
    }
    await save()
    await corrupt(owner, identity, journal)
    const original = await readFile(join(owner, 'owner.json'))
    const owners = new ProcessOwners(root, {version: 'original', component: 'computer', directory: root, environment: {}}, new TestClock())
    if (['version', 'token', 'missing', 'oversized', 'symlink', 'format', 'identity', 'field'].includes(name)) await assert.rejects(owners.inspect('original'))
    const reset = new Reset(directory)
    reset.request('evidence-reset', 0)
    await assert.rejects(reset.complete())
    assert.equal((await owners.active()).has(address('original').slice(7)), true, 'Unconfirmed records remain active or unknown')
    assert.equal(reset.pending, true)
    assert.deepEqual(await readFile(join(owner, 'owner.json')), original)
    const retained = await History.open(new FileStore(state), () => {throw new Error('History must survive')})
    assert.equal(retained.revision, revision)
    assert.equal(retained.generation, 0)
    await retained.close()
    await rm(join(owner, 'journal.json'), {force: true})
    await rm(join(owner, 'starting'), {recursive: true, force: true})
    await save()
    assert.deepEqual(await owners.inspect('original'), journal)
    assert.equal((await owners.active()).size, 0)
    await reset.complete()
    await assert.rejects(readFile(join(owner, 'owner.json')), {code: 'ENOENT'})
  })
})

test('attachment rejects an apparently finished journal whose original identity was not accepted', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-owner-recovery-evidence-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const directory = join(root, address('original').slice(7))
  await mkdir(directory, {mode: 0o700})
  const identity: OwnerIdentity = {token: 'a'.repeat(64), version: 'original', context: {cwd: root, deadline: null}}
  await writeFile(join(directory, 'owner.json'), JSON.stringify(identity))
  await writeFile(join(directory, 'journal.json'), JSON.stringify({token: identity.token, version: 'different', offset: 0, pages: [], finished: true,
    observation: {stdout: 'unaccepted', stderr: '', cursor: 0, more: false, state: 'exited', exitCode: 0, signal: null, timedOut: false, truncated: false}}))
  const owners = new ProcessOwners(root, {version: 'original', component: 'computer', directory: root, environment: {}}, new TestClock())
  const handle = await owners.attach('original')
  await assert.rejects(handle.done, /unavailable/)
  assert.equal((await handle.read()).state, 'unknown')
  assert.equal((await handle.read()).stdout, '')
  await assert.rejects(owners.start('original', {command: 'must-not-run', cwd: root, timeout: 100, bytes: 1024}, [], []), /identity mismatch/)
  assert.equal(JSON.parse(await readFile(join(directory, 'journal.json'), 'utf8')).version, 'different')
})
