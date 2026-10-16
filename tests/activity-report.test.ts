import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readActivityReport} from '../machine/ports/report.ts'
import {readConversationCommands} from '../machine/ports/commands.ts'
import {readTranscriptChunk} from '../machine/ports/transcript.ts'
import {TranscriptActivities} from '../clients/app/src/transcript.ts'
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
  const report = new TranscriptActivities().read(entry!)!
  assert.equal(JSON.stringify(original), bytes)
  assert.equal(entry!.role, 'activity')
  assert.equal(report.status, 'unknown')
  assert.equal(report.code!.text, command)
  assert.equal(report.abbreviated, undefined)
  assert.ok(readActivityReport(report))
  assert.equal(entry!.report, undefined, 'Validation does not rewrite the saved contract')
  assert.deepEqual(new TranscriptActivities().read({...entry!, report}), report)
})

test('retained calls join interleaved status updates across chunks by identity, with no generic or orphan rows', () => {
  const reader = new TranscriptActivities()
  const read = (ordinal: number, nativeId: string | undefined, text: string) => reader.read({ordinal, role: 'activity', text, ...(nativeId ? {nativeId} : {})})
  const consoleCall = read(0, 'console', 'mcp__playwright__browser_console_messages — pending')!
  const screenshot = read(1, 'screenshot', 'mcp__playwright__browser_take_screenshot — pending')!
  assert.equal(consoleCall.title, 'mcp__playwright__browser_console_messages')
  assert.equal(consoleCall.code, undefined)
  assert.equal(consoleCall.status, 'pending')
  assert.deepEqual(read(4, 'console', 'completed'), {...consoleCall, status: 'completed'})
  assert.deepEqual(read(5, 'screenshot', 'failed'), {...screenshot, status: 'failed'})
  assert.equal(read(6, 'missing', 'completed'), undefined)
  assert.equal(read(7, undefined, 'completed'), undefined)
  assert.notEqual(read(8, 'another-console', 'mcp__playwright__browser_console_messages — pending')!.id, consoleCall.id)
  assert.equal(read(9, 'source', 'echo completed')!.title, 'echo completed', 'Literal command content is not a status')
})

test('ACP command source survives compact headings and status-only patches without inferred shell or execution authority', () => {
  const source = "cat > example.js <<'EOF'\n" + 'console.log("original 🍓")\n'.repeat(80) + 'EOF'
  const owner = new ACPReports('native', 4, '/workspace')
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

// Coding agents name files by absolute paths under a long working folder; the
// person reads them from that folder, as the agent works there.
test('agent reports and permission questions read paths from the working folder, keeping contents and the original update exact', async () => {
  const {workingFolder} = await import('../components/acp/presentation.ts'), {permissionRequest} = await import('../components/acp/interaction.ts')
  const cwd = 'C:\\Users\\Person\\AppData\\Local\\Berry\\workspace', place = workingFolder(cwd)
  assert.equal(place('mkdir -p "C:/Users/Person/AppData/Local/Berry/workspace/word-count"'), 'mkdir -p "word-count"')
  assert.equal(place('ls "c:\\users\\person\\appdata\\local\\berry\\workspace"'), 'ls "."')
  assert.equal(place('mkdir -p "C:/Users/Person/AppData/Local/Berry/workspace/a" && ls "C:/Users/Person/AppData/Local/Berry/workspace/"'), 'mkdir -p "a" && ls "."')
  assert.equal(place('C:/Users/Person/AppData/Local/Berry/workspace-old/a.js'), 'C:/Users/Person/AppData/Local/Berry/workspace-old/a.js')
  assert.equal(workingFolder('/mnt/c/work')('cat /mnt/c/work/a.js /mnt/c/workshop/b.js'), 'cat a.js /mnt/c/workshop/b.js')
  const report = new ACPReports('native', 4, cwd).update({sessionUpdate: 'tool_call', toolCallId: 'edit', title: 'Write C:\\Users\\Person\\AppData\\Local\\Berry\\workspace\\a.js',
    kind: 'edit', status: 'pending', content: [{type: 'diff', path: cwd + '\\a.js', oldText: null, newText: 'const home = "C:\\Users\\Person\\AppData\\Local\\Berry\\workspace"'}]})!
  assert.equal(report.title, 'Write a.js')
  assert.deepEqual(report.changes, [{path: 'a.js', before: null, after: 'const home = "C:\\Users\\Person\\AppData\\Local\\Berry\\workspace"'}], 'File contents stay exact')
  const question = permissionRequest({sessionId: 'native', toolCall: {toolCallId: 'run', kind: 'execute', title: 'cd "C:/Users/Person/AppData/Local/Berry/workspace/a" && npm test'},
    options: [{optionId: 'yes', name: 'Yes', kind: 'allow_once'}, {optionId: 'no', name: 'No', kind: 'reject_once'}]},
    [{optionId: 'yes', name: 'Yes', kind: 'allow_once'}, {optionId: 'no', name: 'No', kind: 'reject_once'}], 'Claude Code', cwd, false)
  assert.deepEqual(question, {question: 'Allow Claude Code to run this command?', details: 'cd "a" && npm test',
    options: [{id: 'choice_0', label: 'Yes'}, {id: 'choice_1', label: 'No'}], multiple: false, allowText: false})
  // The step just above already names it; the question does not repeat it.
  const repeated = permissionRequest({sessionId: 'native', toolCall: {toolCallId: 'edit', kind: 'edit', title: 'Write a.js'},
    options: [{optionId: 'yes', name: 'Yes', kind: 'allow_once'}]}, [{optionId: 'yes', name: 'Yes', kind: 'allow_once'}], 'Claude Code', cwd, true)
  assert.equal(repeated.details, undefined)
})
