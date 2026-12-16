import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, readFile, copyFile, rm, access} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join, delimiter} from 'node:path'
import {extractNodeDistribution} from '../adapters/computer/node-distribution.ts'

test('Node archives support full and selective extraction despite Windows PATH tar', async t => {
  const root = await mkdtemp(join(tmpdir(), 'berry-node-archive-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  const name = 'node-fixture', source = join(root, name), shadow = join(root, 'path')
  await mkdir(source)
  await mkdir(shadow)
  await writeFile(join(source, 'node.exe'), 'verified runtime bytes')
  await writeFile(join(source, 'LICENSE'), 'license')
  await writeFile(join(source, 'extra'), 'full distribution only')
  const windows = process.platform === 'win32'
  const tar = windows ? join(process.env.SystemRoot!, 'System32', 'tar.exe') : 'tar'
  // A PATH lookup would execute Node as tar and fail. The actual Windows
  // system archive tool must handle drive-letter paths and ZIP as well as tar.
  if (windows) await copyFile(process.execPath, join(shadow, 'tar.exe'))
  const previous = process.env.PATH
  t.after(() => {if (previous === undefined) delete process.env.PATH; else process.env.PATH = previous})
  process.env.PATH = shadow + delimiter + (previous ?? '')
  for (const suffix of windows ? ['.tar.gz', '.zip'] : ['.tar.gz']) {
    const archive = name + suffix, download = join(root, archive)
    execFileSync(tar, ['-caf', download, '-C', root, name], {timeout: 10000})
    const distribution = {name, archive, download, sha256: '', version: 'fixture'}
    for (const selected of [false, true]) {
      const target = join(root, suffix + '-' + selected)
      await mkdir(target)
      await extractNodeDistribution(distribution, target, selected ? ['node.exe', 'LICENSE'] : [])
      assert.equal(await readFile(join(target, name, 'node.exe'), 'utf8'), 'verified runtime bytes')
      assert.equal(await readFile(join(target, name, 'LICENSE'), 'utf8'), 'license')
      if (selected) await assert.rejects(access(join(target, name, 'extra')), {code: 'ENOENT'})
      else assert.equal(await readFile(join(target, name, 'extra'), 'utf8'), 'full distribution only')
    }
  }
})
