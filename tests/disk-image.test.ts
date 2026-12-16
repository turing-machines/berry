import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, rm, stat, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {tmpdir} from 'node:os'
import {DiskImage} from '../adapters/distribution/disk-image.ts'

test('a vendor image copies a signed bundle and detaches before retiring its private mount directory', async t => {
  const destination = await mkdtemp(join(tmpdir(), 'berry-image-output-'))
  t.after(() => rm(destination, {recursive: true, force: true}))
  let mount = '', copied = false, detached = false
  const image = new DiskImage(async (command, args) => {
    if (args[0] === 'attach') {
      assert.equal(command, '/usr/bin/hdiutil')
      assert.deepEqual(args.slice(0, -1), ['attach', '/vendor.dmg', '-readonly', '-nobrowse', '-mountpoint'])
      mount = args.at(-1)!
      assert.ok(!mount.startsWith(destination))
      await mkdir(join(mount, 'Vendor.app'))
      await writeFile(join(mount, 'Vendor.app', 'content'), 'vendor bytes')
    } else if (command === '/usr/bin/ditto') {
      assert.deepEqual(args, ['--rsrc', '--extattr', join(mount, 'Vendor.app'), destination])
      await writeFile(join(destination, 'content'), await readFile(join(mount, 'Vendor.app', 'content')))
      copied = true
    } else {
      assert.equal(command, '/usr/bin/hdiutil')
      assert.deepEqual(args, ['detach', mount])
      assert.ok(copied)
      assert.ok((await stat(mount)).isDirectory())
      detached = true
    }
  })
  await image.copy('/vendor.dmg', 'Vendor.app', destination, t.signal)
  assert.ok(detached)
  assert.equal(await readFile(join(destination, 'content'), 'utf8'), 'vendor bytes')
  await assert.rejects(stat(dirname(mount)), {code: 'ENOENT'})
})

test('cancelled copying still detaches with a separate bounded cleanup signal', async () => {
  const cancelled = new Error('Copy cancelled'), controller = new AbortController()
  let mount = '', detached = false
  const image = new DiskImage(async (command, args, signal) => {
    if (args[0] === 'attach') mount = args.at(-1)!
    else if (command === '/usr/bin/ditto') {
      controller.abort(cancelled)
      signal.throwIfAborted()
    } else {
      assert.notEqual(signal, controller.signal)
      assert.equal(signal.aborted, false)
      detached = true
    }
  })
  await assert.rejects(image.copy('/vendor.dmg', 'Vendor.app', '/unused-output', controller.signal), error => error === cancelled)
  assert.ok(detached)
  await assert.rejects(stat(dirname(mount)), {code: 'ENOENT'})
})

test('concurrent copies cannot replace an owned mount before it is created', async t => {
  const image = new DiskImage(async () => {})
  const first = image.copy('/vendor.dmg', 'Vendor.app', '/unused-output', t.signal)
  await assert.rejects(image.copy('/other.dmg', 'Other.app', '/unused-output', t.signal), /unresolved mount/)
  await first
})

test('an uncertain attach is reconciled by detach before cleanup, without repeating attachment', async t => {
  const failure = new Error('Lost attach reply'), calls: string[] = []
  let mount = ''
  const image = new DiskImage(async (_command, args) => {
    calls.push(args[0]!)
    if (args[0] === 'attach') {mount = args.at(-1)!; throw failure}
  })
  await assert.rejects(image.copy('/vendor.dmg', 'Vendor.app', '/unused-output', t.signal), error => error === failure)
  assert.deepEqual(calls, ['attach', 'detach'])
  await assert.rejects(stat(dirname(mount)), {code: 'ENOENT'})
})

test('a failed detach retains the mount outside failed package output and preserves both original errors', async t => {
  const output = await mkdtemp(join(tmpdir(), 'berry-image-output-'))
  let mount = ''
  t.after(async () => {
    await rm(output, {recursive: true, force: true})
    // This controlled command never mounted a filesystem.
    if (mount) await rm(dirname(mount), {recursive: true, force: true})
  })
  const copyFailure = new Error('Copy failed'), detachFailure = new Error('Lost detach reply')
  const image = new DiskImage(async (command, args) => {
    if (args[0] === 'attach') {
      mount = args.at(-1)!
      await writeFile(join(mount, 'vendor-content'), 'must survive')
    } else if (command === '/usr/bin/ditto') throw copyFailure
    else throw detachFailure
  })
  await assert.rejects(image.copy('/vendor.dmg', 'Vendor.app', output, t.signal), error => {
    assert.ok(error instanceof AggregateError)
    assert.deepEqual(error.errors, [copyFailure, detachFailure])
    assert.ok(error.message.includes(dirname(mount)))
    return true
  })
  await rm(output, {recursive: true})
  assert.equal(await readFile(join(mount, 'vendor-content'), 'utf8'), 'must survive')
  await assert.rejects(image.copy('/vendor.dmg', 'Vendor.app', output, t.signal), /unresolved mount/)
})
