import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import test from 'node:test'

const root = resolve(import.meta.dirname, '../..')
const allowed: Readonly<Record<string, readonly string[]>> = {
  core: ['core'],
  aci: ['aci', 'core'],
  ports: ['ports', 'core', 'aci'],
  machine: ['machine', 'core', 'aci', 'ports'],
  adapters: ['adapters', 'core', 'aci', 'ports'],
  server: ['server', 'core', 'machine'],
  composition: ['composition', 'core', 'aci', 'ports', 'machine', 'adapters', 'server'],
}

test('architecture dependency edges point only inward', async () => {
  for (const [layer, dependencies] of Object.entries(allowed)) {
    for (const file of await typescriptFiles(join(root, layer))) {
      const source = await readFile(file, 'utf8')
      for (const match of source.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
        const target = resolve(dirname(file), match[1]!)
        const targetLayer = relative(root, target).split(sep)[0]!
        assert.ok(
          dependencies.includes(targetLayer),
          `${relative(root, file)} cannot import ${relative(root, target)}`,
        )
      }
    }
  }
})

test('repository source and documentation use English only', async () => {
  for (const file of await textFiles(root)) {
    const source = await readFile(file, 'utf8')
    assert.doesNotMatch(source, /\p{Script=Cyrillic}/u, `${relative(root, file)} contains Cyrillic text`)
  }
})

async function typescriptFiles(directory: string): Promise<string[]> {
  const result: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) result.push(...await typescriptFiles(path))
    else if (entry.name.endsWith('.ts')) result.push(path)
  }
  return result
}

async function textFiles(directory: string): Promise<string[]> {
  const result: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory() && ['.berry', '.expo', 'node_modules'].includes(entry.name)) continue
    const path = join(directory, entry.name)
    if (entry.isDirectory()) result.push(...await textFiles(path))
    else if (/\.(?:ts|tsx|md|json)$/.test(entry.name) || entry.name === 'main' || entry.name === '.env.example') result.push(path)
  }
  return result
}
