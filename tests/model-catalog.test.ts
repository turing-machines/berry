import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { parse, stringify } from 'yaml'
import { models } from '../composition/models.ts'
import type { ModelDescriptor } from '../machine/models/catalog.ts'

const source = readFileSync(new URL('../assemblies/models.yaml', import.meta.url), 'utf8')
const send: typeof fetch = async () => { throw new Error('Catalog loading must not perform network IO') }
const needs = { operation: 'generation' as const, tools: false, structured_output: false }
const select = { select: { operation: 'generation' as const, input_modalities: ['text'] } }

test('YAML owns connections, settings, price metadata and preference without changing code', () => {
  const data = parse(source) as { models: ModelDescriptor[]; preference: string[] }
  data.preference = ['openrouter-sonnet', 'anthropic-haiku']
  data.models = data.models.map(d => d.connection === 'openrouter-sonnet'
    ? { ...d, defaults: { max_output_tokens: 777 }, pricing: null } : d)
  const catalog = models(stringify(data), { openrouter: 'fixture-key' }, send)
  const selected = catalog.resolve(select, needs)
  assert.equal(selected.descriptor.connection, 'openrouter-sonnet')
  assert.equal(selected.settings.max_output_tokens, 777)
  assert.equal(selected.descriptor.pricing, null)
  assert.equal(catalog.resolve({ ...select, max_output_tokens: 42 }, needs).settings.max_output_tokens, 42)
  assert.throws(() => catalog.resolve({ ...select, temperature: 3 }, needs), /No configured model/)
  assert.equal(models(source, {}, send).bindings.length, 0)
})

test('catalog rejects malformed declarations even when that provider has no credentials', () => {
  for (const bad of [
    '', 'models: []\npreference: []\npreference: []', 'models: &list []\npreference: *list',
    'models: !unknown []\npreference: []', 'models: []\npreference: []\napi_key: forbidden',
    source.replace('provider: anthropic', 'provider: misspelled'),
    source.replace('tools: true', 'tools: true\n    api_key: forbidden'),
    source.replace('amount: \'1\'', 'amount: 1'),
    source.replace('max_output_tokens: 1024', 'max_output_tokens: 0'),
    source.replace('  - openrouter-haiku', '  - absent-connection'),
    source.replace('connection: openrouter-haiku', 'connection: anthropic-haiku'),
  ]) assert.throws(() => models(bad, {}, send))
})
