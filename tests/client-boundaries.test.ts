import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, writeFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'

const checker = fileURLToPath(new URL('../scripts/arch-check.ts', import.meta.url))

// Exercise the maintained checker against real source graphs, not a duplicate
// implementation of its policy. The fixtures own no runtime or user state.
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'berry-client-boundaries-'))
  t.after(() => rm(root, {recursive: true, force: true}))
  for (const path of ['machine', 'server', 'adapters', 'components', 'native', 'bundles', 'composition', 'utils',
    'clients/cli', 'bench/terminal-bench/src', 'clients/desktop', 'clients/ui-kit', 'clients/shared', 'clients/app/src/ui', 'clients/app/src/platform', 'clients/app/src/components'])
    await mkdir(join(root, path), {recursive: true})
  const put = async (path: string, value: string) => {
    await mkdir(dirname(join(root, path)), {recursive: true})
    await writeFile(join(root, path), value)
  }
  await put('tsconfig.json', JSON.stringify({compilerOptions: {noEmit: true, allowImportingTsExtensions: true, jsx: 'preserve'}, include: ['**/*.ts', '**/*.tsx']}))
  await put('clients/app/tsconfig.json', JSON.stringify({extends: '../../tsconfig.json', include: ['**/*.ts', '**/*.tsx']}))
  await put('clients/tsconfig.architecture.json', JSON.stringify({extends: '../tsconfig.json', compilerOptions: {allowJs: true, checkJs: false}, include: ['desktop/*', 'ui-kit/*']}))
  for (const path of ['clients/app/index.ts', 'clients/app/App.tsx', 'clients/shared/api.ts', 'clients/shared/storage.ts',
    'clients/app/src/client.ts', 'clients/app/src/components/agents.tsx', 'clients/app/src/platform/dialog.tsx', 'clients/app/src/ui/contracts.ts'])
    await put(path, 'export {}\n')
  await put('clients/shared/storage.ts', 'export interface Storage {read(key: string): Promise<string | null>}\n')
  const run = () => spawnSync(process.execPath, [checker], {cwd: root, encoding: 'utf8', timeout: 15000})
  return {put, run}
}

test('client foundation and platform boundaries are enforced on actual imports', async t => {
  const {put, run} = await fixture(t)
  assert.equal(run().status, 0, 'The empty graph must be admissible')
  for (const target of ['../client.ts', '../components/agents.tsx', '../../../shared/api.ts', '../platform/dialog.tsx']) {
    await put('clients/app/src/ui/control.tsx', `import '${target}'\n`)
    const result = run()
    assert.equal(result.status, 1, `A UI primitive must not import ${target}: ${result.stdout}${result.stderr}`)
    assert.match(result.stderr, /outside its boundary/)
  }
  await put('clients/app/src/ui/control.tsx', "import type {Storage} from '../../../shared/storage.ts'\n")
  await put('clients/app/src/platform/dialog.native.tsx', "import type {} from './dialog.tsx'\n")
  assert.match(run().stderr, /platform implementation/, 'Even type-only native imports must select independent contracts')
  await put('clients/app/src/platform/dialog.native.tsx', "import type {} from '../ui/contracts.ts'\n")
  await put('clients/app/src/platform/diagram.native.tsx', "import './dialog'\n")
  assert.equal(run().status, 0, 'Portable contracts and storage remain admissible')
  await put('clients/app/src/platform/dialog.tsx', "import '../components/agents.tsx'\n")
  assert.match(run().stderr, /outside its boundary/, 'A platform adapter must not import a feature screen')
  await put('clients/app/src/platform/dialog.tsx', 'export {}\n')
  await put('clients/app/src/ui/a.ts', "import './b.ts'\n")
  await put('clients/app/src/ui/b.ts', "import './a.ts'\n")
  assert.match(run().stderr, /Circular dependency/, 'Composition still requires an acyclic graph')
})


test('desktop and catalog JavaScript participate in the same architecture graph', async t => {
  const {put, run} = await fixture(t)
  await put('clients/desktop/main.mjs', "import '../app/src/client.ts'\n")
  assert.match(run().stderr, /outside its boundary/, 'Desktop must not load renderer business state')
  await put('clients/desktop/main.mjs', 'export {}\n')
  await put('clients/ui-kit/client.jsx', "import '../shared/api.ts'\n")
  assert.match(run().stderr, /outside its boundary/, 'The authored renderer must not acquire machine API custody')
  await put('clients/ui-kit/client.jsx', 'export {}\n')
  await put('clients/desktop/preload.cjs', "const fs = require('node:fs')\n")
  assert.match(run().stderr, /preload/, 'The sandboxed preload has only its explicit Electron bridge dependency')
  await put('clients/desktop/preload.cjs', "const {contextBridge} = require('electron')\n")
  assert.equal(run().status, 0, 'The narrow Electron bridge is supported')
  await put('clients/desktop/main.mjs', "import './generated/unowned.mjs'\n")
  assert.match(run().stderr, /Unknown desktop generated source/, 'Generated imports need a declared source owner')
  await put('clients/desktop/main.mjs', "import './generated/credentials.mjs'\n")
  assert.match(run().stderr, /Missing canonical desktop source/, 'A missing declared owner cannot count as a checked dependency')
  await put('composition/credential-environment.ts', 'export {}\n')
  assert.equal(run().status, 0, 'A declared generated module resolves to its canonical build source')
  await put('clients/desktop/a.mjs', "import './b.mjs'\n")
  await put('clients/desktop/b.mjs', "import './a.mjs'\n")
  assert.match(run().stderr, /Circular dependency/, 'Desktop JavaScript cannot hide a cycle from the TS graph')
})
