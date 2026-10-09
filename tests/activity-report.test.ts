import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readActivityReport} from '../machine/ports/report.ts'
import {readConversationCommands} from '../machine/ports/commands.ts'

test('advisory reports accept bounded snapshots but never actions or oversized content', () => {
  const report = {type: 'activity.report', id: 'foreign-42', title: 'Review', status: 'running',
    steps: [{text: 'Inspect the input', status: 'pending'}], changes: [{path: '/example', before: null, after: 'new'}]}
  assert.deepEqual(readActivityReport(report), report)
  for (const change of [{actions: [{execute: 'write'}]}, {status: 'allow_once'}, {id: ''}, {text: 'x'.repeat(8193)},
    {steps: Array(33).fill({text: '', status: 'pending'})}, {changes: [{path: '/example', before: 0, after: ''}]}])
    assert.equal(readActivityReport({...report, ...change}), undefined)
})

test('command suggestions are bounded ordinary text, with complete withdrawal and no action fields', () => {
  const command = {name: 'review', description: 'Review input', hint: 'scope'}
  assert.deepEqual(readConversationCommands({type: 'conversation.commands', commands: [command]}), [command])
  assert.deepEqual(readConversationCommands({type: 'conversation.commands', commands: []}), [])
  for (const commands of [[command, command], [{...command, name: '/review'}], [{...command, name: 'a\nb'}],
    [{...command, action: 'execute'}], [{...command, hint: 'x'.repeat(201)}]])
    assert.equal(readConversationCommands({type: 'conversation.commands', commands}), undefined)
})
