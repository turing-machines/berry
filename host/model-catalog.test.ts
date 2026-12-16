import assert from 'node:assert/strict'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {pathToFileURL} from 'node:url'
import {openrouter} from '../adapters/models/openrouter/provider.ts'
import {modelCatalog, readModelCatalog} from './model-catalog.ts'

test('catalog reads follow the current bytes and isolate caller edits', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'berry-catalog-'))
  t.after(() => rm(directory, {recursive: true, force: true}))
  const file = pathToFileURL(join(directory, 'models.yaml'))
  const publish = (id: string) => writeFile(file, JSON.stringify({preference: ['text'], models: [{key: 'text', id}]}))
  await publish('first')
  readModelCatalog(file).entries.get('text')!.id = 'edited'
  assert.equal(readModelCatalog(file).entries.get('text')?.id, 'first')
  await publish('other')
  assert.equal(readModelCatalog(file).entries.get('text')?.id, 'other')
  await writeFile(file, '{}')
  assert.throws(() => readModelCatalog(file), /Invalid model catalog/)
})

test('model selection uses one binding per model and preserves defaults for other operations', () => {
  const model = 'openai/gpt-6-sol', catalog = modelCatalog('openrouter', openrouter, model)
  const matches = catalog.candidates.filter(item => item.kind === 'generation' && item.model === model)
  assert.equal(matches.length, 1)
  assert.equal(matches[0]?.id, 'openrouter/gpt-6-sol-stream')
  assert.equal(matches[0]?.selected, true)
  assert.ok(catalog.candidates.some(item => item.kind === 'embedding' && item.selected))
  assert.throws(() => modelCatalog('openrouter', openrouter, 'gpt-6-sol'), /Use the provider model ID openai\/gpt-6-sol/)
})
