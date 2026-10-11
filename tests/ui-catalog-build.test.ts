import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, copyFile, writeFile, readFile, symlink, realpath, rm} from 'node:fs/promises'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {dirname, join, resolve} from 'node:path'
import {tmpdir} from 'node:os'

test('UI catalog bytes depend on declared renderer sources rather than unrelated files in the build directory', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-ui-catalog-build-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const outputs: Buffer[][] = []
  for (const variant of ['clean', 'unrelated-source']) {
    const root = join(directory, variant), kit = join(root, 'clients/ui-kit')
    await mkdir(kit, {recursive: true})
    for (const name of ['build.mjs', 'catalog.mjs', 'client.jsx', 'stream.mjs', 'style.css', 'diagram.mjs'])
      await copyFile(resolve('clients/ui-kit', name), join(kit, name))
    await symlink(await realpath('clients/ui-kit/node_modules'), join(kit, 'node_modules'), 'junction')
    for (const source of ['clients/app/src/ui/reference-chip.tsx', 'clients/shared/conversation-access.ts',
      'scripts/build-cache.ts', 'scripts/workload.ts', 'evals/lease.ts', 'evals/evidence.ts',
      'clients/shared/state.ts', 'server/protocol.ts', 'machine/memory/json.ts', 'machine/agent-welcome.ts', 'utils/object.ts']) {
      await mkdir(dirname(join(root, source)), {recursive: true})
      await copyFile(resolve(source), join(root, source))
    }
    await symlink(await realpath('clients/app/node_modules'), join(root, 'clients/app/node_modules'), 'junction')
    if (variant === 'unrelated-source') await writeFile(join(kit, 'unrelated.jsx'),
      'export const unrelated = <div className="w-[137px] text-fuchsia-950 rotate-[17deg]" />\n')
    await promisify(execFile)(process.execPath, ['build.mjs'], {cwd: kit, timeout: 60000})
    outputs.push(await Promise.all(['catalog.json', 'client.js', 'stream.js', 'style.css'].map(name => readFile(join(root, 'adapters/json-render/dist', name)))))
  }
  for (let index = 0; index < outputs[0]!.length; index++) assert.deepEqual(outputs[1]![index], outputs[0]![index])
  const catalog = JSON.parse(outputs[0]![0]!.toString())
  assert.ok(Object.keys(catalog.components).length > 0)
  assert.match(outputs[0]![3]!.toString(), /\.flex[{:]/, 'The declared renderer components still contribute their utilities')
})
