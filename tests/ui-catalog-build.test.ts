import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, writeFile, readFile, rm} from 'node:fs/promises'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {snapshot} from '../evals/snapshot.ts'

test('UI catalog bytes depend on declared renderer sources rather than unrelated files in the build directory', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-ui-catalog-build-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  // Capture the actual build owner and its dependencies. A hand-maintained
  // subset used to break whenever the owner gained an ordinary shared import.
  const {directory: root} = await snapshot(process.cwd(), join(directory, 'source'))
  const kit = join(root, 'clients/ui-kit')
  const outputs: Buffer[][] = []
  for (const variant of ['clean', 'unrelated-source']) {
    if (variant === 'unrelated-source') await writeFile(join(kit, 'unrelated.jsx'),
      'export const unrelated = <div className="w-[137px] text-fuchsia-950 rotate-[17deg]" />\n')
    await promisify(execFile)(process.execPath, ['build.mjs'], {cwd: kit, timeout: 60000,
      env: {...process.env, BERRY_BUILD_CACHE: join(directory, '.build-cache')}})
    outputs.push(await Promise.all(['catalog.json', 'client.js', 'stream.js', 'style.css'].map(name => readFile(join(root, 'adapters/json-render/dist', name)))))
  }
  for (let index = 0; index < outputs[0]!.length; index++) assert.deepEqual(outputs[1]![index], outputs[0]![index])
  const catalog = JSON.parse(outputs[0]![0]!.toString())
  assert.ok(Object.keys(catalog.components).length > 0)
  assert.match(outputs[0]![3]!.toString(), /\.flex[{:]/, 'The declared renderer components still contribute their utilities')
})
