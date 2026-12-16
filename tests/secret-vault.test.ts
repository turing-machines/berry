import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import fs, {chmod, mkdir, mkdtemp, readFile, readdir, rm, rename, writeFile} from 'node:fs/promises'
import {syncBuiltinESMExports} from 'node:module'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {SecretVault} from '../adapters/secrets/vault.ts'

test('namespace publication is exclusive and recovery retains the original authenticated custody', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-vault-identity-')), directory = join(root, 'custody'), moved = join(root, 'moved')
  t.after(() => rm(root, {recursive: true, force: true}))
  const [vault, concurrent] = await Promise.all([SecretVault.load('vault', directory), SecretVault.load('vault', directory)])
  assert.equal(vault.storeIdentity, concurrent.storeIdentity)
  await vault.write('absent', {action: 'create', name: 'TOKEN', entry: {value: 'controlled', uses: ['process'], hint: ''}})
  const original = await vault.read('TOKEN'), bytes = await readFile(join(directory, 'vault')), identity = vault.storeIdentity
  vault.close(); concurrent.close()
  await rm(join(directory, 'identity'))
  await rename(directory, moved)
  await assert.rejects(SecretVault.load('vault', moved), /identity is missing/)
  const recovered = await SecretVault.load('vault', moved, {retainIdentity: identity})
  assert.equal(recovered.storeIdentity, identity)
  assert.deepEqual(await recovered.read('TOKEN'), original)
  assert.deepEqual(await readFile(join(moved, 'vault')), bytes)
  recovered.close()
  await assert.rejects(SecretVault.load('vault', moved, {retainIdentity: 'another-store'}), /differs/)
})

test('a killed vault writer releases exclusion and staging without changing accepted custody', {timeout: 15000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-vault-writer-'))
  const protection = {id: 'controlled', async seal(key: Uint8Array) {return key}, async open(key: Uint8Array) {return key}}
  const vault = (await SecretVault.load('vault', directory, {protection}))
  const entry = {value: 'controlled-original', uses: ['process'], hint: 'Preserve this grant'}
  const snapshot = await vault.write((await vault.inspect()).revision, {action: 'create', name: 'TOKEN', entry})
  const files = (await readdir(directory)).sort(), original = await vault.read('TOKEN')
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import {once} from 'node:events'
    import fs from 'node:fs/promises'
    import {syncBuiltinESMExports} from 'node:module'
    import {join} from 'node:path'
    import {SecretVault} from ${JSON.stringify(new URL('../adapters/secrets/vault.ts', import.meta.url).href)}
    const protection = {id: 'controlled', async open(key) {return key}, async seal(key) {return key}}
    const vault = (await SecretVault.load('vault', process.argv[1], {protection}))
    const rename = fs.rename
    fs.rename = async (from, to) => {
      if (to === join(vault.directory, 'vault')) {
        process.send('writing')
        await once(process, 'message')
      }
      return rename(from, to)
    }
    syncBuiltinESMExports()
    await vault.write((await vault.inspect()).revision, {action: 'replace', name: 'TOKEN',
      entry: {value: 'controlled-uncommitted', uses: ['process'], hint: ''}})
  `, directory], {stdio: ['ignore', 'ignore', 'pipe', 'ipc'], signal: AbortSignal.timeout(10000)})
  const exited = once(child, 'exit'), writing = once(child, 'message')
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    try {await exited} finally {await rm(directory, {recursive: true, force: true})}
  })
  assert.deepEqual(await writing, ['writing', undefined])
  const inProgress = (await readdir(directory)).sort()
  const competing = (await SecretVault.load('vault', directory, {protection}))
  const blocked = Promise.withResolvers<void>(), exec = DatabaseSync.prototype.exec
  t.mock.method(DatabaseSync.prototype, 'exec', function(this: DatabaseSync, sql: string) {
    try {return exec.call(this, sql)} catch (error) {blocked.resolve(); throw error}
  })
  const waiting = competing.write(snapshot.revision, {action: 'replace', name: 'TOKEN', entry: {...entry, value: 'controlled-recovered'}})
  await blocked.promise
  assert.deepEqual((await readdir(directory)).sort(), inProgress, 'A waiting writer cannot discard the live writer staging')
  assert.deepEqual(await competing.read('TOKEN'), original)
  child.kill('SIGKILL')
  assert.deepEqual(await exited, [null, 'SIGKILL'])
  await waiting
  assert.equal((await vault.read('TOKEN'))!.value, 'controlled-recovered')
  assert.deepEqual((await readdir(directory)).sort(), files, 'Recovery removes abandoned staging files')
  await assert.rejects(competing.write(snapshot.revision, {action: 'remove', name: 'TOKEN'}), /version conflict/)
})

test('initial custody readers wait for publication and closing cancels a waiting reader', {timeout: 15000}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-vault-read-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const vault = (await SecretVault.load('vault', directory)), reader = (await SecretVault.load('vault', directory)), cancelled = (await SecretVault.load('vault', directory))
  const publishing = Promise.withResolvers<void>(), publish = Promise.withResolvers<void>(), blocked = Promise.withResolvers<void>()
  const rename = fs.rename, exec = DatabaseSync.prototype.exec
  t.mock.method(fs, 'rename', async (...args: Parameters<typeof fs.rename>) => {
    if (args[1] === join(directory, 'vault')) {publishing.resolve(); await publish.promise}
    return rename(...args)
  })
  syncBuiltinESMExports()
  t.after(() => {t.mock.restoreAll(); syncBuiltinESMExports()})
  t.mock.method(DatabaseSync.prototype, 'exec', function(this: DatabaseSync, sql: string) {
    try {return exec.call(this, sql)} catch (error) {blocked.resolve(); throw error}
  })
  const entry = {value: 'controlled-original', uses: ['process'], hint: 'Preserve this grant'}
  const writing = vault.write((await vault.inspect()).revision, {action: 'create', name: 'TOKEN', entry})
  try {
    await publishing.promise
    const cancellation = assert.rejects(cancelled.read('TOKEN'), {name: 'AbortError'})
    await blocked.promise
    cancelled.close()
    await cancellation
    const reading = reader.read('TOKEN')
    publish.resolve()
    await writing
    assert.deepEqual(await reading, await vault.read('TOKEN'))
    assert.deepEqual((await reader.inspect()).entries.map(item => item.name), ['TOKEN'])
  } finally {publish.resolve(); await writing}
})

test('interrupted initialization recovers its exact custody before observation or another mutation', async t => {
  for (const protectedKey of [false, true]) for (const recover of ['observe', 'mutate']) await t.test(`${protectedKey ? 'protected' : 'plain'}: ${recover}`, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'berry-vault-initial-'))
    t.after(() => rm(directory, {recursive: true, force: true}))
    const protection = protectedKey ? {id: 'controlled', async seal(key: Uint8Array) {return key}, async open(key: Uint8Array) {return key}} : undefined
    const vault = (await SecretVault.load('vault', directory, protection ? {protection} : {}))
    const entry = {value: 'controlled-original', uses: ['process'], hint: 'Retain this hint', origin: 'controlled-import'}
    const absent = await vault.inspect(), rename = fs.rename
    fs.rename = async (from, to) => {
      if (to === join(directory, 'vault')) throw Object.assign(new Error('Controlled publication failure'), {code: 'EIO'})
      return rename(from, to)
    }
    syncBuiltinESMExports()
    try {await assert.rejects(vault.write(absent.revision, {action: 'create', name: 'TOKEN', entry}), {code: 'EIO'})}
    finally {fs.rename = rename; syncBuiltinESMExports()}
    const keyPath = join(directory, protectedKey ? 'key.sealed' : 'key'), originalKey = await readFile(keyPath)
    if (!protectedKey && recover === 'observe') {
      const replacement = join(directory, 'replacement'), pending = await readFile(join(directory, 'writing', 'vault'))
      await writeFile(replacement, Buffer.alloc(32), {mode: 0o600})
      await rename(replacement, keyPath)
      await assert.rejects(vault.inspect(), /ciphertext is missing/)
      assert.deepEqual(await readFile(join(directory, 'writing', 'vault')), pending, 'An unrelated key cannot admit or discard pending custody')
      assert.deepEqual(await readFile(keyPath), Buffer.alloc(32))
      await writeFile(replacement, originalKey, {mode: 0o600})
      await rename(replacement, keyPath)
    }
    const reopened = (await SecretVault.load('vault', directory, protection ? {protection} : {}))
    if (recover === 'observe') assert.equal((await vault.inspect()).entries.length, 1, 'The same instance can finish its interrupted write')
    else await assert.rejects(reopened.write(absent.revision, {action: 'create', name: 'OTHER', entry}), /version conflict/)
    const accepted = await reopened.read('TOKEN')
    assert.ok(accepted)
    const {version, revision, ...value} = accepted
    assert.deepEqual(value, entry)
    assert.equal(revision, (await reopened.inspect()).revision)
    assert.equal((await vault.read('TOKEN'))!.version, version)
    assert.deepEqual(await readFile(keyPath), originalKey, 'Recovery keeps the exact original key envelope')
    assert.equal(await reopened.read('OTHER'), null)
    await assert.rejects(readdir(join(directory, 'writing')), {code: 'ENOENT'})
    await rm(join(directory, 'vault'))
    await assert.rejects(vault.inspect(), /ciphertext is missing/)
    await assert.rejects(reopened.write('absent', {action: 'create', name: 'OTHER', entry}), /ciphertext is missing/)
    assert.deepEqual(await readFile(keyPath), originalKey)
  })
})

test('vault completion refuses directory persistence failures and reconciles uncertain custody', {skip: process.platform === 'win32'}, async t => {
  const cases = [
    ['create', 'parent'], ['create', 'staging'], ['create', 'key'], ['create', 'published'],
    ['replace', 'published'], ['remove', 'published'], ['protect', 'sealed'], ['protect', 'removed'],
  ] as const
  for (const [action, phase] of cases) await t.test(`${action}: ${phase}`, async t => {
    const root = await mkdtemp(join(tmpdir(), 'berry-vault-persistence-')), parent = join(root, 'parent'), directory = join(parent, 'custody')
    t.after(async () => {await chmod(root, 0o700); await rm(root, {recursive: true, force: true})})
    await mkdir(parent, {mode: 0o700})
    // Traversal through another owner's directory does not grant listing it.
    if (phase === 'parent') await chmod(root, 0o100)
    const vault = (await SecretVault.load('vault', directory))
    const entry = {value: 'controlled-original', uses: ['process'], hint: 'Retain the grant'}
    const initial = action === 'create' ? await vault.inspect()
      : await vault.write((await vault.inspect()).revision, {action: 'create', name: 'TOKEN', entry})
    const protection = {id: 'controlled', async seal(key: Uint8Array) {return key}, async open(key: Uint8Array) {return key}}
    const protectedVault = (await SecretVault.load('vault', directory, {protection}))
    const originalOpen = fs.open
    fs.open = async (...args: Parameters<typeof fs.open>) => {
      const handle = await originalOpen(...args), sync = handle.sync.bind(handle)
      handle.sync = async () => {
        const path = args[0]
        if (path === parent && phase === 'parent' || path === join(directory, 'writing') && phase === 'staging')
          throw Object.assign(new Error('Controlled directory persistence failure'), {code: 'EIO'})
        if (path === directory) {
          const files = await readdir(directory)
          const refuse = phase === 'key' && files.includes('key') && !files.includes('vault')
            || phase === 'published' && files.includes('vault') && !(await readdir(join(directory, 'writing'))).includes('vault')
            || phase === 'sealed' && files.includes('key.sealed') && files.includes('key')
            || phase === 'removed' && files.includes('key.sealed') && !files.includes('key')
          if (refuse) throw Object.assign(new Error('Controlled directory persistence failure'), {code: 'EIO'})
        }
        await sync()
      }
      return handle
    }
    syncBuiltinESMExports()
    const change = action === 'remove' ? {action, name: 'TOKEN'} as const
      : {action: action === 'replace' ? 'replace' : 'create', name: 'TOKEN', entry: {...entry, value: 'controlled-new'}} as const
    try {
      await assert.rejects(action === 'protect' ? protectedVault.inspect() : vault.write(initial.revision, change), {code: 'EIO'})
      if (phase === 'published') {
        const pending = await readdir(join(directory, 'writing'))
        await assert.rejects(async () => (await SecretVault.load('vault', directory)).write(initial.revision, change), {code: 'EIO'},
          'A retry must settle publication before discarding recovery material or checking the stale revision')
        assert.deepEqual(await readdir(join(directory, 'writing')), pending)
      }
      if (phase === 'parent') await assert.rejects(async () => (await SecretVault.load('vault', directory)).write(initial.revision, change), {code: 'EIO'},
        'A fresh writer must persist the custody directory left by the failed attempt')
      if (phase === 'key') {
        const pending = await readFile(join(directory, 'writing', 'vault'))
        await assert.rejects(async () => (await SecretVault.load('vault', directory)).inspect(), {code: 'EIO'},
          'Recovery must persist its key before consuming staged ciphertext')
        assert.deepEqual(await readFile(join(directory, 'writing', 'vault')), pending)
      }
      if (phase === 'removed') await assert.rejects(async () => (await SecretVault.load('vault', directory, {protection})).inspect(), {code: 'EIO'},
        'Missing plaintext is not proof that its removal reached disk')
    } finally {fs.open = originalOpen; syncBuiltinESMExports()}
    const reopened = await SecretVault.load('vault', directory, action === 'protect' ? {protection} : {})
    if (phase === 'parent' || phase === 'staging') await reopened.write(initial.revision, change)
    else if (action === 'protect') await reopened.inspect()
    else await assert.rejects(reopened.write(initial.revision, change), /version conflict/)
    const value = await reopened.read('TOKEN')
    if (action === 'remove') assert.equal(value, null)
    else {
      assert.ok(value)
      const {version: _, revision: __, ...retained} = value
      assert.deepEqual(retained, {...entry, value: action === 'protect' ? entry.value : 'controlled-new'})
    }
    if (action === 'protect') {
      await assert.rejects(readFile(join(directory, 'key')), {code: 'ENOENT'})
      await reopened.write((await reopened.inspect()).revision, {action: 'replace', name: 'TOKEN', entry})
    }
    await assert.rejects(readdir(join(directory, 'writing')), {code: 'ENOENT'})
  })
})
