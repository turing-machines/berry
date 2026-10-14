import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {join} from 'node:path'
import {pathToFileURL} from 'node:url'
import {parse} from 'yaml'
import {readMachineConfig} from '../composition/machine-config.ts'

test('the exact native smoke child program parses before loading any platform dependency', () => {
  const source = readFileSync(new URL('../scripts/macos-smoke.mjs', import.meta.url), 'utf8')
  const template = source.match(/  const program = (`[\s\S]*?`)\n  const backend/)
  assert.ok(template, 'Inspect the actual authored child program')
  // Only the authored template is evaluated. Its interpolations substitute
  // fixture paths; the child program and its native imports never execute.
  const program = new Function('pathToFileURL', 'join', 'host', 'directory', 'artifact', 'return ' + template[1])
  for (const arch of ['arm64', 'x64']) {
    const text = program(pathToFileURL, join, '/private/Runtime Résumé 🍓/host', '/private/Witness Résumé 🍓', {arch})
    const result = spawnSync(process.execPath, ['--check', '--input-type=module'], {input: text, encoding: 'utf8', timeout: 10000, maxBuffer: 65536})
    assert.equal(result.status, 0, result.stderr)
  }
})

test('both native Mac trials create supported model-free private machine declarations', () => {
  for (const path of ['macos-smoke.mjs', 'macos-install-smoke.mjs']) {
    const source = readFileSync(new URL('../scripts/' + path, import.meta.url), 'utf8')
    const literal = source.match(/(?:await writeFile|writeFileSync)\(assembly, ('(?:\\.|[^'])*')\)/)
    assert.ok(literal, path)
    const authored = new Function('return ' + literal[1])()
    const configuration = readMachineConfig(parse(authored), 'darwin')
    assert.equal(configuration.entry, null)
    assert.equal(configuration.startup, undefined)
    assert.deepEqual(configuration.capabilities, [])
    assert.deepEqual(configuration.permissions, [])
  }
})
