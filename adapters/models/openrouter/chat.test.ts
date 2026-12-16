import assert from 'node:assert/strict'
import test from 'node:test'
import {GenerationResponseError} from '../generation-response-error.ts'
import {ModelFunctions} from '../model-functions.ts'
import {readJsonText} from '../../../utils/json-text.ts'
import {restoreTextCalls} from './chat.ts'

const dsml = (body: string) => `\n\n<｜DSML｜ calls>\n<｜DSML｜ invoke name="computer_exec">\n${body}</｜DSML｜ invoke>\n</｜DSML｜ calls>`
const parameter = (name: string, text: boolean, value: string) =>
  `<｜DSML｜ parameter name="${name}" string="${text}">${value}</｜DSML｜ parameter>\n`

test('a tool call a supplier returned as DSML text becomes a proposal the routine can run or correct', () => {
  const functions = new ModelFunctions([{id: 'computer.exec', description: 'Run', input: {type: 'object'}, output: {}}])
  const [name] = Array.from(functions.declarations.keys())
  const proposals = (content: string) => {
    const message = restoreTextCalls({role: 'assistant', content: content.replace('computer_exec', name!)}, 3) as
      {content: string; tool_calls: {id: string; function: {name: string; arguments: string}}[]}
    return {message, calls: message.tool_calls.map(call =>
      functions.proposal(call.id, call.function.name, () => readJsonText(call.function.arguments), 4096))}
  }

  const clean = proposals('Checking.' + dsml(parameter('command', true, 'bash')
    + parameter('args', false, '["-lc", "echo \\"1 < 2\\""]') + parameter('timeout', false, '30000')))
  assert.equal(clean.message.content, 'Checking.')
  assert.equal(clean.message.tool_calls[0]!.id, 'call_t3_0')
  assert.deepEqual(clean.calls.map(call => 'input' in call && call.input),
    [{command: 'bash', args: ['-lc', 'echo "1 < 2"'], timeout: 30000}])

  // The observed failure: the model repeats a member, so its supplier leaves the call as text.
  const repeated = proposals(dsml(parameter('command', true, 'bash') + parameter('command', true, 'bash')))
  assert.equal(repeated.message.content, '')
  assert.match(String('inputError' in repeated.calls[0]! && repeated.calls[0].inputError), /unique object members/)

  const answer = {role: 'assistant', content: 'The parser reads <invoke name="x"> elements.'}
  assert.equal(restoreTextCalls(answer, 3), answer)
  assert.throws(() => restoreTextCalls({role: 'assistant', content: '<｜DSML｜ calls>\n<｜DSML｜ invoke name="computer_exec">'}, 3),
    (error: unknown) => error instanceof GenerationResponseError && error.reason === 'incomplete_tool_call')
})
