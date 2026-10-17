import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtemp, readdir, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

// Desktop builds install the vendored package while checks resolve the local
// one. On 2026-10-17 they differed: types used GatewayFailure.refusal, and the
// packaged runtime treated Cloud's refusals as transient failures.
test('the installed Cloud client is the vendored package desktop builds install', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-vendored-client-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  execFileSync('tar', ['-xzf', new URL('../vendor/berry-cloud-client-0.1.0.tgz', import.meta.url).pathname, '-C', directory])
  const packed = join(directory, 'package'), installed = new URL('../node_modules/@berry/cloud-client/', import.meta.url).pathname
  const files = (await readdir(packed)).sort()
  assert.deepEqual((await readdir(installed)).sort(), files)
  for (const file of files) assert.ok((await readFile(join(packed, file))).equals(await readFile(join(installed, file))), file + ' differs from the vendored package')
})
