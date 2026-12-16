import {test} from 'node:test'
import assert from 'node:assert/strict'
import {destination} from '../host/ui/destination.ts'
import {destinationURL, parseDestination} from '../host/ui/destination.ts'

test('identical relative file paths retain their original session in native and web addresses', () => {
  const file = {kind: 'file', runtimeId: 'runtime', generation: 1, resource: 'workspace', id: 'report.pdf', session: 'taxes'} as const
  for (const origin of [undefined, 'https://client.example']) assert.deepEqual(parseDestination(destinationURL(file, origin), origin), file)
  assert.notEqual(destinationURL(file), destinationURL({...file, session: 'family'}))
  assert.throws(() => parseDestination(destinationURL(file) + '&session=family'), /Invalid destination/)
  assert.throws(() => destination({...file, session: ''}), /Invalid destination/)
})

test('native and web links retain exact identity and never admit commands or ambiguous fields', () => {
  for (const kind of ['session', 'thread', 'agent', 'execution'] as const) {
    const value = {kind, runtimeId: 'runtime', generation: 7, id: 'runtime/execution/8'}
    assert.deepEqual(parseDestination(destinationURL(value)), value)
    assert.deepEqual(parseDestination(destinationURL(value, 'https://client.example'), 'https://client.example'), value)
    for (const suffix of ['&token=secret', '&generation=8', '&action=new', '#fragment']) {
      assert.throws(() => parseDestination(destinationURL(value) + suffix))
    }
    assert.throws(() => parseDestination(destinationURL(value, 'https://attacker.example'), 'https://client.example'))
  }
  for (const value of [null, [], {kind: 'prepared'}, {kind: 'thread', runtimeId: 'm', generation: -1, id: 'i'}]) assert.throws(() => destination(value))
  assert.throws(() => parseDestination('berry://user:password@open/thread?runtime=m&generation=0&id=i'))
})

test('tab addresses of resources and session interfaces round-trip and hold exactly their own fields', () => {
  for (const value of [{kind: 'resource', runtimeId: 'runtime', generation: 2, id: 'browser'},
    {kind: 'interface', runtimeId: 'runtime', generation: 2, session: 'session-1', id: 'notes'},
    {kind: 'browser', runtimeId: 'runtime', generation: 2, resource: 'browser', id: 'page-1'}] as const) {
    assert.deepEqual(parseDestination(destinationURL(value)), value)
    assert.deepEqual(parseDestination(destinationURL(value, 'https://client.example'), 'https://client.example'), value)
  }
  assert.equal(destinationURL({kind: 'interface', runtimeId: 'runtime', generation: 2, session: 'session-1', id: 'notes'}),
    'berry://open/interface?runtime=runtime&generation=2&session=session-1&id=notes')
  assert.throws(() => destination({kind: 'interface', runtimeId: 'runtime', generation: 2, id: 'notes'}), /Invalid destination/)
  assert.throws(() => destination({kind: 'browser', runtimeId: 'runtime', generation: 2, id: 'page-1'}), /Invalid destination/)
  assert.throws(() => destination({kind: 'resource', runtimeId: 'runtime', generation: 2, id: 'browser', session: 'extra'}), /Invalid destination/)
  assert.throws(() => parseDestination('berry://open/tab?runtime=runtime&generation=2&id=x'), /Invalid destination/)
})

test('page addresses carry client-owned identities without a runtime page catalog', () => {
  const page = {kind: 'page', runtimeId: 'runtime', generation: 2, id: 'billing'} as const
  assert.equal(destinationURL(page), 'berry://open/page?runtime=runtime&generation=2&id=billing')
  assert.deepEqual(parseDestination(destinationURL(page)), page)
  assert.deepEqual(parseDestination(destinationURL(page, 'https://client.example'), 'https://client.example'), page)
  assert.throws(() => destination({...page, id: ''}), /Invalid destination/)
})
