import {test} from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import type {IncomingMessage} from 'node:http'
import {body} from '../server/request.ts'

test('HTTP JSON admission shares MIME parsing and refuses ambiguous parameters before reading', async () => {
  let reads = 0
  const request = (type: string) => Object.assign(Readable.from((async function* () {reads++; yield Buffer.from('{"exact":true}')} )()),
    {headers: {'content-type': type}}) as unknown as IncomingMessage
  assert.deepEqual(await body(request('Application/JSON; charset="utf-8"'), 128), {exact: true})
  const before = reads
  await assert.rejects(body(request('application/json; charset=utf-8; CHARSET=latin1'), 128), /Expected uncompressed application\/json/)
  assert.equal(reads, before)
})
