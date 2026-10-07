import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readClientState} from '../clients/app/src/client-storage.ts'
import type {Storage} from '../clients/app/src/client-storage.ts'

test('client state survives address changes and adopts earlier endpoint keys without erasing originals', async () => {
  const key = 'machine-id/instances/instance-id', old = 'http://127.0.0.1:40101/' + key
  const retained = JSON.stringify({draft: {text: 'Keep me', attachments: []}, pending: {id: 'original', content: 'Uncertain'},
    anchor: {id: 'message-1', position: 1, offset: 20}})
  const values = new Map([[old, retained]])
  const storage: Storage = {read: async key => values.get(key) ?? null, keys: async () => [...values.keys()],
    write: async (key, value) => {values.set(key, value)}}
  assert.equal(await readClientState(storage, key, 'http://127.0.0.1:40202'), retained)
  assert.equal(values.get(old), retained)
  await storage.write(key, 'new authoritative value')
  assert.equal(await readClientState(storage, key, 'http://127.0.0.1:40303'), 'new authoritative value')
  assert.equal(await readClientState(storage, 'different-machine/instances/instance-id', 'http://127.0.0.1:40101'), null)
})

test('conflicting endpoint drafts and failed adoption writes preserve every original value', async () => {
  const key = 'machine/instances/instance', first = 'http://127.0.0.1:40001/' + key, second = 'http://127.0.0.1:40002/' + key
  const values = new Map([[first, 'first draft'], [second, 'second draft']])
  const storage: Storage = {read: async key => values.get(key) ?? null, keys: async () => [...values.keys()],
    write: async () => {throw new Error('Controlled storage refusal')}}
  await assert.rejects(readClientState(storage, key, 'http://127.0.0.1:40003'), /Conflicting/)
  assert.equal(values.get(first), 'first draft'); assert.equal(values.get(second), 'second draft'); assert.equal(values.has(key), false)
  values.delete(second)
  await assert.rejects(readClientState(storage, key, 'http://127.0.0.1:40003'), /storage refusal/)
  assert.equal(values.get(first), 'first draft'); assert.equal(values.has(key), false)
})
