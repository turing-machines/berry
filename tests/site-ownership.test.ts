import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Site} from '../server/site.ts'

test('a site retains its admitted files and dispatch methods after construction', async t => {
  const bytes = Buffer.from('Original document')
  const file = {path: '/index.html', mimeType: 'text/html', bytes}
  const content = {files: [file], index: file.path, owner: 'original',
    async call() {return {owner: this.owner}}, inspect() {return {owner: this.owner}}}
  const site = new Site(content); t.after(() => site.close())
  const url = await site.listen()
  bytes.fill(120); file.mimeType = 'application/octet-stream'
  content.call = async () => ({owner: 'replacement'})
  content.inspect = () => ({owner: 'replacement'})
  const document = await fetch(url)
  const call = await fetch(url + 'api/calls/selected', {method: 'POST',
    headers: {'content-type': 'application/json'}, body: JSON.stringify({requestId: 'original'})})
  const observation = await fetch(url + 'api/executions/original')
  assert.deepEqual({text: await document.text(), mediaType: document.headers.get('content-type'),
    result: await call.json(), observation: await observation.json()},
  {text: 'Original document', mediaType: 'text/html', result: {owner: 'original'}, observation: {owner: 'original'}})
})
