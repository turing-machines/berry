import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {checkpointSources, scaleAllowances} from '../evals/scenarios/agent-builder/checkpoints.ts'
import {join, resolve} from 'node:path'
import {parse} from 'yaml'
import {buildAssembly} from '../composition/assembly.ts'

test('the checkpoint evaluation sources are the shipped builder with scaled connection allowances', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'berry-checkpoints-'))
  const {assembly, bundle} = checkpointSources(64, directory)
  const shipped = parse(readFileSync('examples/machines/agent-builder/machine.yaml', 'utf8')), generated = parse(readFileSync(assembly, 'utf8'))
  assert.deepEqual({...generated, packages: shipped.packages}, shipped)
  assert.equal(generated.packages['berry/agent-builder'].source, './agent-builder-64/package.yaml')
  for (const file of readdirSync('bundles/agent-builder')) {
    const original = readFileSync(join('bundles/agent-builder', file), 'utf8'), copy = readFileSync(join(bundle, file), 'utf8')
    if (file === 'package.yaml') { assert.equal(copy.replaceAll(`manifest: ${resolve('bundles')}/`, 'manifest: ../'), original); continue }
    assert.equal(scaleAllowances(original, 64), copy)
    assert.equal(copy.replace(/\b(calls|steps): \d+\b/g, 'N'), original.replace(/\b(calls|steps): \d+\b/g, 'N'), file + ' differs beyond its allowances')
  }
  assert.match(readFileSync(join(bundle, 'agent_builder.md'), 'utf8'), /calls: 64\n\s+steps: 192/)
  assert.match(readFileSync(join(bundle, 'resume.md'), 'utf8'), /calls: 64\n\s+steps: 192/)
  assert.doesNotMatch(readFileSync(join(bundle, 'agent_builder.md'), 'utf8'), /calls: 512/)
  await buildAssembly(assembly)
  rmSync(directory, {recursive: true, force: true})
})
