import { test } from 'node:test'
import assert from 'node:assert/strict'
import { imageInputs } from '../scripts/fixtures/vision.ts'

test('vision evidence requires image message parts, not image declarations or base64 in text', () => {
  const raw = 'YWJjZA=='
  const text = {body:{messages:[{role:'user', content:JSON.stringify({image:raw,mediaType:'image/jpeg', note:'data:image/jpeg;base64,'+raw})}]}}
  assert.deepEqual(imageInputs(text), [])
  const media = {body:{messages:[{role:'user',content:[{type:'image_url',image_url:{url:'data:image/jpeg;base64,'+raw}}]}]}}
  assert.deepEqual(imageInputs(media), [{mediaType:'image/jpeg', raw}])
  assert.deepEqual(imageInputs({body:{messages:[{role:'user',content:[{type:'text',text:JSON.stringify(media)}]}]}}), [])
})
