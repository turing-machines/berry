import {test} from 'node:test'
import assert from 'node:assert/strict'
import {ModelCredential} from '../components/models/credential.ts'
import type {SecretUse} from '../machine/secrets.ts'
import {TestClock} from './helpers.ts'

for (const operation of ['open', 'authorize'] as const) test(`closing model custody rejects a pending ${operation}`, async () => {
  const read = Promise.withResolvers<SecretUse>()
  const credential = new ModelCredential('model', {clock: new TestClock(), environment: {}, secrets: {version: 'fixture', use: async () => read.promise}},
    {id: 'model', version: 1, selection: {package: {id: 'provider', revision: '1', dependencies: [], capabilities: []}, enabled: true, dependencies: {}, configuration: {secret: 'selected'}}})
  const pending = operation === 'open' ? credential.open() : credential.authorize({value: 'fixture-only', version: '1'})
  credential.close()
  read.resolve({value: 'fixture-only', version: '1'})
  await assert.rejects(pending, /closed/)
  assert.throws(() => credential.resolve(undefined), /closed/)
})
