import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, statSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import {fileURLToPath} from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { FileStore } from '../adapters/stores/file.ts'
import { History } from '../machine/history/history.ts'

const fixture = fileURLToPath(new URL('./fixtures/storage-process.ts', import.meta.url))

test('a second process cannot acquire ownership; closing releases the file', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-writer-'))
  const path = join(directory, 'machine.sqlite')
  const history = await History.open(new FileStore(path), () => 'exclusive-test')
  t.after(async () => {await history.close(); rmSync(directory, {recursive: true, force: true})})
  const locked = spawnSync(process.execPath, [fixture, 'open', path], { encoding: 'utf8', timeout: 5_000 })
  assert.notEqual(locked.status, 0)
  assert.match(locked.stderr, /locked/)
  await history.close()
  const reopened = spawnSync(process.execPath, [fixture, 'open', path], { encoding: 'utf8', timeout: 5_000 })
  assert.equal(reopened.status, 0, reopened.stderr)
})

test('SIGKILL before, during and after the actual FileStore transaction preserves an atomic boundary', async t => {
  for (const mode of ['before', 'during', 'after']) {
    await t.test(mode, async t => {
      const directory = mkdtempSync(join(tmpdir(), `berry-crash-${mode}-`))
      t.after(() => rmSync(directory, { recursive: true, force: true }))
      const path = join(directory, 'machine.sqlite')
      const initial = await History.open(new FileStore(path), () => 'crash-test')
      await initial.commit(1, [{ type: 'baseline' }], ['retained'])
      await initial.close()
      const worker = spawn(process.execPath, [fixture, mode, path], { stdio: ['ignore', 'pipe', 'pipe'] })
      t.after(() => { worker.kill('SIGKILL') })
      let stderr = ''
      worker.stderr.on('data', chunk => { stderr += String(chunk) })
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error(`No checkpoint: ${stderr}`)), 5_000)
        worker.once('error', error => { clearTimeout(timeout); reject(error) })
        worker.once('exit', code => { clearTimeout(timeout); reject(new Error(`Worker exited ${code}: ${stderr}`)) })
        worker.stdout.once('data', chunk => {
          clearTimeout(timeout)
          if (String(chunk).includes('checkpoint')) resolve()
          else reject(new Error('Unexpected worker output'))
        })
      })
      if (mode === 'during') {
        assert.ok(statSync(`${path}-wal`).size > 1_000_000, 'Uncommitted pages must have spilled beyond the 64-KiB cache into WAL')
        assert.equal(existsSync(`${path}-shm`), false, 'The exclusive owner requires no shared-memory index')
      }
      const exited = once(worker, 'exit')
      worker.kill('SIGKILL')
      await exited
      const snapshot = () => Object.fromEntries(readdirSync(directory).sort().map(name => [name, readFileSync(join(directory, name))]))
      const interrupted = snapshot()
      await assert.rejects(History.open(new FileStore(path, {readOnly: true}), () => assert.fail()), /writable recovery/)
      assert.deepEqual(snapshot(), interrupted, 'An update inspection must not create sidecars or recover the original database')
      const recovered = await History.open(new FileStore(path), () => 'must-not-replace')
      assert.equal(recovered.machineId, 'crash-test')
      assert.equal(recovered.revision, mode === 'after' ? 3 : 2)
      if (mode === 'after') assert.equal((await recovered.value(recovered.commits[2]!.values[0]!.$ref)),
        Array.from({length: 100_000}, (_, index) => String(index).padStart(6, '0') + ' payload').join(''))
      await recovered.commit(recovered.revision, [{ type: 'continues-after-crash' }])
      await recovered.close()
      assert.equal(existsSync(`${path}-wal`), false, 'Clean close checkpoints through SQLite before releasing writer ownership')
      const settled = snapshot()
      const reader = await History.open(new FileStore(path, {readOnly: true}), () => assert.fail())
      assert.equal(reader.revision, mode === 'after' ? 4 : 3)
      await reader.close()
      assert.deepEqual(snapshot(), settled, 'Recovered closed databases remain inspectable without any file changes')
    })
  }
})

test('foreign SQLite databases and corrupt committed records fail closed', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-corruption-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const foreign = join(directory, 'foreign.sqlite')
  const db = new DatabaseSync(foreign)
  db.exec('CREATE TABLE valuable (text TEXT); INSERT INTO valuable VALUES (\'preserve\')')
  db.close()
  await assert.rejects(History.open(new FileStore(foreign), () => 'unused'), /Not a supported/)
  const preserved = new DatabaseSync(foreign)
  assert.equal(preserved.prepare('SELECT text FROM valuable').get()!['text'], 'preserve')
  preserved.close()

  const path = join(directory, 'machine.sqlite')
  const history = await History.open(new FileStore(path), () => 'corruption-test')
  await history.commit(1, [{ type: 'original' }])
  await history.close()
  const corrupt = new DatabaseSync(path)
  corrupt.exec("UPDATE commits SET envelope = replace(envelope, 'original', 'modified') WHERE sequence = 1")
  corrupt.close()
  await assert.rejects(async () => await History.open(new FileStore(path), () => 'unused'), /Corrupt/)
})
