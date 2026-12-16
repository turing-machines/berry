import assert from 'node:assert/strict'
import {globSync} from 'node:fs'
import {stat} from 'node:fs/promises'
import {dirname, join, resolve} from 'node:path'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {readPackageManifest, splitTarget} from '../host/package-manifest.ts'

const root = fileURLToPath(new URL('../', import.meta.url))

test('every authored package, agent and example has a valid flat berry.json whose targets and dependencies exist', async () => {
  const manifests = globSync(['packages/**/berry.json', 'agents/**/berry.json', 'examples/**/berry.json'], {
    cwd: root,
    exclude: ['**/node_modules/**'],
  }).sort()
  assert.ok(manifests.length >= 50, `Expected authored manifests, found ${manifests.length}`)

  for (const rel of manifests) {
    const dir = dirname(join(root, rel))
    const manifest = await readPackageManifest(dir, {requireName: true})
    assert.ok(manifest.name, `Missing name in ${rel}`)
    const targets = [
      ...(manifest.main ? [manifest.main] : []),
      ...Object.values(manifest.entries ?? {}),
    ]
    for (const target of targets) {
      const {file} = splitTarget(target)
      const info = await stat(join(dir, file))
      assert.ok(info.isFile(), `Missing target file ${file} referenced by ${rel}`)
    }
    if (manifest.ui) {
      const uiPath = manifest.ui === '.' ? dir : join(dir, manifest.ui)
      assert.ok((await stat(uiPath)).isDirectory(), `Missing ui directory ${manifest.ui} in ${rel}`)
    }
    for (const [dep, spec] of Object.entries(manifest.dependencies ?? {})) {
      assert.ok(!spec.endsWith('.bundle'), `Legacy .bundle dependency ${dep} in ${rel}`)
      if (spec !== '*' && !spec.startsWith('sha256:')) {
        assert.ok((await stat(resolve(dir, spec))).isDirectory(), `Missing dependency directory ${spec} for ${dep} in ${rel}`)
      }
    }
  }
})
