import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readActivityReport} from '../machine/ports/report.ts'
import {readConversationCommands} from '../machine/ports/commands.ts'
import {readTranscriptChunk} from '../machine/ports/transcript.ts'
import {ACPReports} from '../components/acp/presentation.ts'

test('advisory reports accept bounded snapshots but never actions or oversized content', () => {
  const report = {type: 'activity.report', id: 'foreign-42', title: 'Review', status: 'running',
    steps: [{text: 'Inspect the input', status: 'pending'}], changes: [{path: '/example', before: null, after: 'new'}]}
  assert.deepEqual(readActivityReport(report), report)
  for (const change of [{actions: [{execute: 'write'}]}, {status: 'allow_once'}, {id: ''}, {text: 'x'.repeat(8193)},
    {code: {text: 'x'.repeat(65537)}}, {code: {text: 'safe', execute: true}}, {code: {text: 'safe', language: 42}},
    {steps: Array(33).fill({text: '', status: 'pending'})}, {changes: [{path: '/example', before: 0, after: ''}]}])
    assert.equal(readActivityReport({...report, ...change}), undefined)
})

test('retained activity text reaches the same report contract without changing saved evidence or inventing status', () => {
  const command = "cat > example.css <<'EOF'\n" + ':root { --accent: cyan; }\n'.repeat(50) + 'EOF\ncompleted'
  const original = [{ordinal: 12, role: 'activity', nativeId: 'original-tool', text: command}]
  const bytes = JSON.stringify(original), [entry] = readTranscriptChunk(original)
  assert.equal(JSON.stringify(original), bytes)
  assert.equal(entry!.role, 'activity')
  assert.equal(entry!.report!.status, 'unknown')
  assert.equal(entry!.report!.code!.text, command)
  assert.equal(entry!.report!.abbreviated, undefined)
  assert.ok(readActivityReport(entry!.report))
  assert.deepEqual(readTranscriptChunk([entry]), [entry], 'The shared projection is idempotent')
})

test('ACP command source survives compact headings and status-only patches without inferred shell or execution authority', () => {
  const source = "cat > example.js <<'EOF'\n" + 'console.log("original 🍓")\n'.repeat(80) + 'EOF'
  const owner = new ACPReports('native', 4)
  const initial = owner.update({sessionUpdate: 'tool_call', toolCallId: 'opaque', title: source,
    kind: 'execute', status: 'in_progress', rawInput: {command: source}})!
  const completed = owner.update({sessionUpdate: 'tool_call_update', toolCallId: 'opaque', title: null, content: null, status: 'completed'})!
  assert.equal(initial.title, "cat > example.js <<'EOF'")
  assert.equal(initial.code!.text, source)
  assert.equal(initial.code!.language, undefined)
  assert.equal(initial.abbreviated, false, 'A compact heading does not abbreviate the retained source')
  assert.deepEqual(completed.code, initial.code)
  assert.equal(completed.status, 'completed')
  assert.ok(readActivityReport(completed))
  const large = owner.update({sessionUpdate: 'tool_call', toolCallId: 'large', title: 'Run', rawInput: {command: 'x'.repeat(65537)}})!
  assert.equal(large.code!.text.length, 65536); assert.equal(large.abbreviated, true)
  assert.ok(readActivityReport(large))
  const replaced = owner.update({sessionUpdate: 'tool_call_update', toolCallId: 'large', content: [], status: 'completed'})!
  assert.equal(replaced.abbreviated, true, 'Replacing output cannot hide abbreviation of the retained input')
  assert.deepEqual(replaced.code, large.code)
})

test('command suggestions are bounded ordinary text, with complete withdrawal and no action fields', () => {
  const command = {name: 'review', description: 'Review input', hint: 'scope'}
  assert.deepEqual(readConversationCommands({type: 'conversation.commands', commands: [command]}), [command])
  assert.deepEqual(readConversationCommands({type: 'conversation.commands', commands: []}), [])
  for (const commands of [[command, command], [{...command, name: '/review'}], [{...command, name: 'a\nb'}],
    [{...command, action: 'execute'}], [{...command, hint: 'x'.repeat(201)}]])
    assert.equal(readConversationCommands({type: 'conversation.commands', commands}), undefined)
})
