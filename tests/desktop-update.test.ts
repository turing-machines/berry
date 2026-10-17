import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, mkdirSync, cpSync, readFileSync, writeFileSync, rmSync, existsSync, realpathSync, symlinkSync} from 'node:fs'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {compose} from '../composition/compose.ts'
import {writeDesktopManifest} from '../scripts/desktop-deploy.ts'
import {address} from '../machine/memory/value.ts'
import {encode} from '../machine/memory/value.ts'
import {DatabaseSync} from 'node:sqlite'
import {History} from '../machine/history/history.ts'
import {FileStore} from '../adapters/stores/file.ts'
import {updateDesktop} from '../scripts/desktop-update.ts'

test('installer bootstrap has no dependency on worktree packages or generated UI', t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-installer-bootstrap-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  mkdirSync(join(root, 'scripts')); mkdirSync(join(root, 'clients/desktop'), {recursive: true})
  writeFileSync(join(root, 'package.json'), '{"type":"module"}')
  for (const file of ['desktop-update.ts', 'desktop-deploy.ts', 'ui-catalogs.ts']) cpSync(join('scripts', file), join(root, 'scripts', file))
  cpSync('clients/desktop/deployment.ts', join(root, 'clients/desktop/deployment.ts'))
  const url = pathToFileURL(join(root, 'scripts/desktop-update.ts')).href
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', `await import(${JSON.stringify(url)})`],
    {cwd: root, encoding: 'utf8', timeout: 10000})
  assert.equal(result.status, 0, result.stderr)
})

for (const layout of [1, 2] as const) test(`explicit desktop repacking of a ${layout === 1 ? 'schema 1' : 'layout 2'} History preserves original bytes and all logical records under continuous writer exclusion`, async t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-desktop-repacking-'))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  symlinkSync(realpathSync('node_modules'), join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  const source = join(root, 'source'), host = join(source, 'resources/runtime/host'), state = join(root, 'machine.sqlite')
  mkdirSync(join(host, 'composition'), {recursive: true})
  for (const folder of ['machine', 'utils', 'adapters/stores', 'adapters/clock']) cpSync(folder, join(host, folder), {recursive: true})
  cpSync('composition/runtime-compatibility.ts', join(host, 'composition/runtime-compatibility.ts'))
  cpSync('composition/history-repack.ts', join(host, 'composition/history-repack.ts'))
  const readerPath = join(host, 'composition/runtime-compatibility.ts'), fenced = join(root, 'writer-fenced')
  writeFileSync(readerPath, readFileSync(readerPath, 'utf8') + `
    const originalOpen = RuntimeCompatibility.open.bind(RuntimeCompatibility)
    RuntimeCompatibility.open = async path => {
      const reader = await originalOpen(path), close = reader.close.bind(reader)
      reader.close = async () => {
        await close()
        if (!path.includes('.repacked-')) return
        const {SqliteStore} = await import('../adapters/stores/sqlite.ts')
        let blocked = false
        try {const writer = new SqliteStore(${JSON.stringify(state)}); writer.close()}
        catch (error) {if (!/locked/.test(error.message)) throw error; blocked = true}
        if (!blocked) throw new Error('Writer escaped the installation fence')
        const {writeFileSync} = await import('node:fs')
        writeFileSync(${JSON.stringify(fenced)}, 'continuous writer exclusion')
      }
      return reader
    }
  `)
  writeFileSync(join(host, 'composition/distribution.ts'), 'export const distribution = {types: []}\n')
  writeFileSync(join(source, 'package.json'), '{"type":"module"}')
  writeFileSync(join(source, 'Berry.exe'), 'Controlled repacking distribution')
  writeFileSync(join(source, 'resources/app.asar'), 'Controlled repacking client')
  writeDesktopManifest(source)
  const original = await compose(join(root, 'fixture.sqlite'), [], 1)
  await original.state!.set('user', 'document', 0, {text: 'The exact original document'})
  await original.close()
  const fixture = new FileStore(join(root, 'fixture.sqlite'), {readOnly: true}), history = await History.open(fixture, () => assert.fail())
  const rows = [], records = await Array.fromAsync(fixture.read())
  for (const commit of history.commits) rows.push({commit, hash: address(commit), values: Object.fromEntries(
    await Promise.all(commit.values.map(async ref => [ref.$ref, await history.value(ref.$ref)])))})
  await history.close()
  const old = new DatabaseSync(state)
  if (layout === 1) {
    old.exec('CREATE TABLE commits (sequence INTEGER PRIMARY KEY, record TEXT NOT NULL) STRICT; PRAGMA application_id=1111839321; PRAGMA user_version=1')
    for (const row of rows) old.prepare('INSERT INTO commits VALUES (?, ?)').run(row.commit.sequence, encode(row))
  } else {
    // Layout 2 kept each record's envelope with a checksum and its pages beside it.
    old.exec(`CREATE TABLE commits (sequence INTEGER PRIMARY KEY, record TEXT NOT NULL) STRICT;
      CREATE TABLE blocks (ref TEXT PRIMARY KEY, sequence INTEGER NOT NULL REFERENCES commits(sequence), value TEXT NOT NULL) STRICT;
      CREATE INDEX blocks_sequence ON blocks(sequence); PRAGMA application_id=1111839321; PRAGMA user_version=2`)
    for (const text of records) {
      const {blocks, ...envelope} = JSON.parse(text) as {blocks: Record<string, unknown>; commit: {sequence: number}}
      old.prepare('INSERT INTO commits VALUES (?, ?)').run(envelope.commit.sequence, encode({...envelope, checksum: address({...envelope, blocks} as never)} as never))
      for (const [page, body] of Object.entries(blocks)) old.prepare('INSERT INTO blocks VALUES (?, ?, ?)').run(page, envelope.commit.sequence, encode(body as never))
    }
  }
  old.close()
  const bytes = readFileSync(state), target = join(root, 'installed'), head = rows.at(-1)!.hash
  await assert.rejects(updateDesktop(source, target, state, () => {}), /supported Berry history/)
  assert.equal(existsSync(target), false)
  assert.deepEqual(readFileSync(state), bytes)
  const held = new DatabaseSync(state + '.lock')
  held.exec('BEGIN EXCLUSIVE')
  try {await assert.rejects(updateDesktop(source, target, state, () => {}, head, undefined, true), /locked/)}
  finally {held.close()}
  await assert.rejects(updateDesktop(source, target, state, () => {}, address('stale'), undefined, true), /machine changed/)
  assert.equal(existsSync(target), false)
  assert.deepEqual(readFileSync(state), bytes)
  const result = await updateDesktop(source, target, state, () => {}, head, undefined, true)
  assert.ok(result.backup)
  assert.equal(readFileSync(fenced, 'utf8'), 'continuous writer exclusion')
  assert.deepEqual(readFileSync(result.backup!), bytes)
  assert.equal(result.compatibility!.head, head)
  const restored = await compose(state, [], 1)
  try {assert.deepEqual((await restored.state!.get('user', 'document')).value, {text: 'The exact original document'})}
  finally {await restored.close()}
  const repeated = await updateDesktop(source, target, state, () => {}, head, undefined, true)
  assert.equal(repeated.conversion, undefined, 'The current format has no repeated copy or migration')
  assert.equal(repeated.backup, undefined)
})

test('desktop update executes the staged reader, refuses a live or incompatible history, and retains data', async t => {
  const root = mkdtempSync(join(tmpdir(), 'berry-desktop-update-')), source = join(root, 'source'), target = join(root, 'installed')
  t.after(() => rmSync(root, {recursive: true, force: true}))
  // The copied staged reader uses the test project's locked dependencies.
  // Keep this fixture-only link outside the verified distribution manifest.
  symlinkSync(realpathSync('node_modules'), join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  const host = join(source, 'resources/runtime/host'), state = join(root, 'machine.sqlite')
  mkdirSync(join(host, 'composition'), {recursive: true})
  for (const folder of ['machine', 'utils', 'adapters/stores', 'adapters/clock']) cpSync(folder, join(host, folder), {recursive: true})
  cpSync('composition/runtime-compatibility.ts', join(host, 'composition/runtime-compatibility.ts'))
  cpSync('composition/history-repack.ts', join(host, 'composition/history-repack.ts'))
  // This controlled distribution supplies no components; the machine below
  // selects none. The staged reader must still enforce the writer exclusion.
  writeFileSync(join(host, 'composition/distribution.ts'), 'export const distribution = {types: []}\n')
  writeFileSync(join(source, 'package.json'), '{"type":"module"}')
  writeFileSync(join(source, 'Berry.exe'), 'Controlled distribution executable')
  writeFileSync(join(source, 'resources/app.asar'), 'Controlled client application')
  writeDesktopManifest(source)
  const machine = await compose(state, [], 1)
  await machine.state!.set('user', 'document', 0, {text: 'Original account work'})
  const id = machine.id, revision = machine.revision
  const stopped = join(root, 'stopped')
  const retired = spawnSync(process.execPath, ['scripts/desktop-update.ts', source, target, state], {encoding: 'utf8', timeout: 20000})
  assert.notEqual(retired.status, 0); assert.match(retired.stderr, /Use npm run desktop/)
  assert.equal(existsSync(target), false, 'The retired entrypoint cannot install files')
  const code = `import {updateDesktop} from ${JSON.stringify(pathToFileURL(resolve('scripts/desktop-update.ts')).href)}
    import {writeFileSync} from 'node:fs'
    const [source, target, state, head, expected, raced] = process.argv.slice(2)
    console.log(JSON.stringify(await updateDesktop(source, target, state, () => {
      writeFileSync(${JSON.stringify(stopped)}, 'stopped')
      if (raced) writeFileSync(target + '/.berry-desktop-files.json', raced)
    }, head || undefined, expected || undefined)))`
  const caller = join(root, 'update.mjs'); writeFileSync(caller, code)
  const run = (head?: string, destination = target, data = state, expected?: string, raced?: string) => spawnSync(process.execPath,
    [caller, source, destination, data, head ?? '', expected ?? '', ...(raced ? [raced] : [])], {encoding: 'utf8', timeout: 20000})
  const executable = readFileSync(join(source, 'Berry.exe'))
  writeFileSync(join(source, 'Berry.exe'), 'corrupted candidate')
  const corrupted = run()
  assert.notEqual(corrupted.status, 0); assert.match(corrupted.stderr, /hash mismatch/)
  assert.equal(existsSync(stopped), false, 'Candidate corruption refuses before stopping the application')
  writeFileSync(join(source, 'Berry.exe'), executable)
  try {
    const live = run()
    assert.notEqual(live.status, 0)
    assert.match(live.stderr, /locked/)
    assert.equal(existsSync(target), false)
  } finally {await machine.close()}
  const before = readFileSync(state)
  const stale = run(address('different final head'))
  assert.notEqual(stale.status, 0); assert.match(stale.stderr, /machine changed/)
  assert.equal(existsSync(target), false)
  const fresh = join(root, 'fresh'), absent = join(root, 'not-created.sqlite')
  const installed = run(undefined, fresh, absent)
  assert.equal(installed.status, 0, installed.stderr)
  assert.equal(JSON.parse(installed.stdout).compatibility, null)
  assert.equal(existsSync(absent), false, 'Fresh installation creates no machine or compatibility claim')
  const accepted = run()
  assert.equal(accepted.status, 0, accepted.stderr)
  const receipt = JSON.parse(accepted.stdout)
  assert.equal(receipt.compatibility.update.machineId, id)
  assert.equal(receipt.compatibility.revision, revision)
  assert.equal(receipt.candidate, receipt.compatibility.candidate)
  assert.deepEqual(readFileSync(state), before)
  const previous = readFileSync(join(target, '.berry-desktop-files.json'))
  const identity = 'sha256:' + createHash('sha256').update(previous).digest('hex')
  rmSync(stopped)
  const changed = run(undefined, target, state, 'sha256:' + '0'.repeat(64))
  assert.notEqual(changed.status, 0); assert.match(changed.stderr, /Installed desktop changed/)
  assert.equal(existsSync(stopped), false, 'A superseded candidate cannot stop the current app')
  const racingManifest = JSON.stringify({...JSON.parse(previous.toString()), 'concurrent.txt': '1'.repeat(64)})
  const raced = run(undefined, target, state, identity, racingManifest)
  assert.notEqual(raced.status, 0); assert.match(raced.stderr, /Installed desktop changed/)
  assert.equal(readFileSync(join(target, '.berry-desktop-files.json'), 'utf8'), racingManifest)
  assert.deepEqual(readFileSync(state), before)
  // Restore only this disposable test installation; user installations are
  // never rolled back to satisfy a candidate's predecessor assertion.
  writeFileSync(join(target, '.berry-desktop-files.json'), previous)
  assert.equal(run(undefined, target, state, identity).status, 0)
  const crashWriter = join(root, 'crash-writer.mjs')
  writeFileSync(crashWriter, `
    import {compose} from ${JSON.stringify(pathToFileURL(resolve('composition/compose.ts')).href)};
    const machine = await compose(process.argv[2], [], 1);
    await machine.state.set('user', 'after-forced-exit', 0, {text:'Committed before forced exit'});
    console.log(JSON.stringify({machineId:machine.id,generation:machine.generation,revision:machine.revision}));
    process.exit(0);`)
  const crashed = spawnSync(process.execPath, [crashWriter, state], {encoding:'utf8', timeout:20000})
  assert.equal(crashed.status, 0, crashed.stderr)
  assert.equal(readFileSync(state)[18], 2, 'The real child exits without closing its WAL writer')
  const recovered = run(undefined, target, state, identity)
  assert.equal(recovered.status, 0, recovered.stderr)
  const crashReceipt = JSON.parse(crashed.stdout), recoveryReceipt = JSON.parse(recovered.stdout)
  assert.equal(recoveryReceipt.compatibility.update.machineId, crashReceipt.machineId)
  assert.equal(recoveryReceipt.compatibility.update.generation, crashReceipt.generation)
  assert.equal(recoveryReceipt.compatibility.revision, crashReceipt.revision)
  const reopened = await compose(state, [], 1)
  assert.deepEqual((await reopened.state!.get('user','after-forced-exit')).value, {text:'Committed before forced exit'})
  await reopened.close()
  const recoveredBytes = readFileSync(state)
  writeFileSync(join(host, 'composition/runtime-compatibility.ts'), 'throw new Error("This staged reader refuses the retained representation")\n')
  writeDesktopManifest(source)
  const refused = run()
  assert.notEqual(refused.status, 0)
  assert.match(refused.stderr, /This staged reader refuses/)
  assert.deepEqual(readFileSync(join(target, '.berry-desktop-files.json')), previous)
  assert.deepEqual(readFileSync(state), recoveredBytes)
})
