import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs'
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
      const beforeSize = statSync(path).size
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
        assert.equal(existsSync(`${path}-journal`), true)
        assert.ok(statSync(path).size > beforeSize, 'The uncommitted write must have spilled pages to the database')
      }
      const exited = once(worker, 'exit')
      worker.kill('SIGKILL')
      await exited
      const recovered = await History.open(new FileStore(path), () => 'must-not-replace')
      assert.equal(recovered.machineId, 'crash-test')
      assert.equal(recovered.revision, mode === 'after' ? 3 : 2)
      if (mode === 'after') assert.equal((await recovered.value(recovered.commits[2]!.values[0]!.$ref)), 'owned payload'.repeat(100_000))
      await recovered.commit(recovered.revision, [{ type: 'continues-after-crash' }])
      await recovered.close()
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
  corrupt.exec("UPDATE commits SET record = replace(record, 'original', 'modified') WHERE sequence = 1")
  corrupt.close()
  await assert.rejects(async () => await History.open(new FileStore(path), () => 'unused'), /Corrupt/)
})
