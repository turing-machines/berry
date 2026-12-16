import {test} from 'node:test'
import assert from 'node:assert/strict'
import {LocalModels} from '../host/local-models.ts'
import {readModelCatalog} from '../host/model-catalog.ts'
import {conversationProfile, liveCatalog} from '../adapters/models/gemini-live/catalog.ts'

test('a selected Gemini credential binds the shipped conversation profile with its explicit durable-use bounds', async t => {
  const catalog = readModelCatalog(liveCatalog), row = catalog.entries.get('conversation')!
  const profile = conversationProfile(row)
  const models = await new LocalModels({provider: 'gemini'}, undefined, undefined, {GEMINI_API_KEY: 'isolated-key'}).audio(t.signal)
  try {
    assert.equal(models.live?.model, profile.model)
    assert.deepEqual(models.live?.limits, profile.limits)
    assert.equal(profile.limits.milliseconds, 1800000)
    assert.equal(profile.limits.continuation, 'provider_checkpoint')
    assert.throws(() => conversationProfile({...row, session: {...row.session as object, continuation: 'replay'}}))
    assert.throws(() => conversationProfile({...row, input_audio: {...row.input_audio as object, max_samples: 86400480}}))
  } finally {await models.close()}
})
