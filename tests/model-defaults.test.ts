import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {parse} from 'yaml'
import {modelDefaults, modelConnection, readModelRoles} from '../composition/model-defaults.ts'
import {readMachineConfig, readModelPreference} from '../composition/machine-config.ts'
import {models} from '../composition/models.ts'
import {OpenRouterComponent} from '../components/openrouter/component.ts'

const authored = () => parse(readFileSync(new URL('../assemblies/assistant/machine.yaml', import.meta.url), 'utf8'))

test('one central role selection resolves defaults and grants before retention, including an existing optional connection', () => {
  const source = authored()
  source.models.roles.generation = {request: 'openrouter-gpt-6-sol', stream: 'openrouter-gpt-6-sol-stream'}
  const resolved = readMachineConfig(source, 'linux')
  assert.deepEqual(resolved.models!.preference.slice(0, 2), ['openrouter-gpt-6-sol-stream', 'openrouter-gpt-6-sol'])
  assert.deepEqual(resolved.models!.account, ['openrouter-gpt-6-sol-stream', 'openrouter-gpt-6-sol', modelDefaults.classification])
  assert.equal(resolved.permissions.filter(name => name === 'openrouter-gpt-6-sol').length, 1)
  assert.ok(!JSON.stringify(resolved).includes('@models.'))
  assert.ok(!resolved.permissions.includes('openrouter-grok-4.7'))
  const catalog = models([new OpenRouterComponent()], {openrouter: 'controlled'}, async () => {throw new Error('No network')},
    undefined, undefined, resolved.models!.preference)
  for (const interaction of ['request', 'stream'] as const) {
    assert.equal(catalog.resolve({select: {operation: 'generation', interaction}}, {operation: 'generation', tools: false, structured_output: false}, new Set(resolved.permissions)).descriptor.connection,
      'openrouter-gpt-6-sol' + (interaction === 'stream' ? '-stream' : ''))
  }
  assert.equal(modelConnection('@models.classification'), modelDefaults.classification)
  assert.deepEqual(readMachineConfig(authored(), 'linux').models!.preference.slice(0, 2), [modelDefaults.generation.stream, modelDefaults.generation.request])
})

test('unknown roles, recursive references and duplicate authoring refuse before a source can be retained', () => {
  assert.throws(() => modelConnection('@models.unknown'), /Unknown/)
  assert.throws(() => readModelRoles({...modelDefaults, classification: '@models.generation.request'}), /concrete/)
  assert.throws(() => readModelPreference({preference: ['@models.generation.request']}), /preference/)
  assert.throws(() => readModelPreference({preference: ['a'], account: ['b']}), /preference/)
  const ungranted = authored(); ungranted.permissions = []
  assert.throws(() => readMachineConfig(ungranted, 'linux'), /account models/)
  for (const field of ['permissions', 'preference']) {
    const source = authored(), names = field === 'permissions' ? source.permissions : source.models.preference
    names.push(names[0])
    assert.throws(() => readMachineConfig(source, 'linux'), /unique/)
  }
})

test('ordinary generation uses the primary role and a restricted tool mask selects only the configured exception', () => {
  const config = readMachineConfig(authored(), 'linux')
  const catalog = models([new OpenRouterComponent()], {openrouter: 'controlled'}, async () => {throw new Error('No network')},
    undefined, undefined, config.models!.preference)
  for (const interaction of ['request', 'stream'] as const) {
    const select = {operation: 'generation' as const, interaction}
    const needs = {operation: 'generation' as const, tools: true, structured_output: false}
    assert.equal(catalog.resolve({select}, needs, new Set(config.permissions)).descriptor.connection, modelDefaults.generation[interaction])
    assert.equal(catalog.resolve({select: {...select, tool_choice: ['allowed_tools']}}, needs, new Set(config.permissions)).descriptor.connection,
      modelDefaults.toolSelection[interaction])
  }
})
