import assert from 'node:assert/strict'
import {test} from 'node:test'
import {patchDocument} from './patch.ts'

test('a patch can edit an inserted value without mutating either input', () => {
  const document = {tags: ['old']}, inserted = {text: 'draft'}
  const patch = [
    {op: 'add', path: '/tags/-', value: 'new'},
    {op: 'add', path: '/note', value: inserted},
    {op: 'replace', path: '/note/text', value: 'final'},
  ] as const
  assert.throws(() => patchDocument(document, [...patch, {op: 'test', path: '/note/text', value: 'draft'}]))
  assert.deepEqual(patchDocument(document, patch), {tags: ['old', 'new'], note: {text: 'final'}})
  assert.deepEqual(document, {tags: ['old']})
  assert.deepEqual(inserted, {text: 'draft'})
})
