import {modelDefaults} from '../../composition/model-defaults.ts'
import assert from 'node:assert/strict'
import {stringify} from 'yaml'
import {scenario} from '../scenario.ts'
import {MachineDriver} from '../drivers/machine.ts'
import {trajectory} from '../graders/trajectory.ts'
import {buildComposition} from '../../native/build.ts'
import {nightlyConnections} from '../profile.ts'

const source = (name: string, fields: Record<string, unknown>, body: string) => ({path: name + '.md',
  content: `---\n${stringify({name, description: 'Live request configuration witness: ' + name, ...fields})}---\n${body}`})
const request = {select: {operation: 'generation', interaction: 'request'}, max_output_tokens: 1024}
const stream = {select: {operation: 'generation', interaction: 'stream'}, max_output_tokens: 1024}

export default scenario({id: 'model-configuration', version: '1', boundary: 'api', modelMode: 'live', timeoutMs: 600000, evidenceBytes: 134217728,
  description: 'Real Jev request configuration switches between DeepSeek request and stream, then removes callable Tools after an observed result. Completed work is retained across reopening.',
  async run(context) {
    const driver = await MachineDriver.open(context, 'examples/machines/agent-builder/machine.yaml')
    const bundle = buildComposition([
      source('main', {language: 'javascript', tools: ['worker', 'masked']}, `export default async function(input, tools) {
        const first = await tools.worker({marker:'FIRST'}); const second = await tools.worker({marker:'SECOND'});
        const masked = await tools.masked('Record the marker and finish.'); return {first, second, masked}
      }`),
      source('worker', {model: request, configure: {routine: 'configure_model', fields: ['model']},
        input: {type: 'object', properties: {marker: {type: 'string'}}, required: ['marker'], additionalProperties: false}}, 'Return exactly the marker field, no other words.'),
      source('configure_model', {model: {select: {operation: 'classification'}}, output: {oneOf: [
        {const: {model: {select: request.select}}, description: 'Input marker FIRST.'}, {const: {model: {select: stream.select}}, description: 'Input marker SECOND.'},
      ]}}, 'Read evidence.input.text as JSON. FIRST selects the request configuration; SECOND selects stream. Return the selected configuration, not the task answer.'),
      source('masked', {model: request, tools: ['record_marker'], configure: {routine: 'configure_tools', fields: ['tools']}},
        'Call record_marker exactly once. After its result reply exactly VERIFIED.'),
      source('configure_tools', {model: {select: {operation: 'classification'}}, output: {oneOf: [
        {const: {}, description: 'No completed turns.'}, {const: {tools: []}, description: 'At least one completed turn.'},
      ]}}, 'Select from request.context.completed_turns. Zero leaves the original Tools; a positive count removes them.'),
      source('record_marker', {language: 'javascript'}, 'export default () => "VERIFIED"'),
    ], 'main')
    await context.evidence.save('subject.bundle', bundle, 'application/json')
    const admitted = await driver.api.admit(bundle, context.signal)
    const prepared = await driver.api.prepare(admitted, [...nightlyConnections], context.signal)
    const execution = await driver.invoke(prepared.root, 'main', {}, 'configuration')
    const view = await driver.wait(execution)
    assert.deepEqual(view.outcome, {status: 'completed', content: {first: 'FIRST', second: 'SECOND', masked: 'VERIFIED'}})
    const calls = await driver.api.calls(execution, context.signal)
    assert.equal(calls.calls.filter(call => call.name === 'record_marker').length, 1)
    const owners = await Promise.all(view.calls.filter(call => call.target?.definition.name === 'worker').map(call => driver.api.inspect(call.childId!, context.signal)))
    assert.deepEqual(owners.map(owner => owner.calls.filter(call => call.target?.definition.name === 'generate').at(-1)!.target!.id),
      [modelDefaults.generation.request, modelDefaults.generation.stream])
    await context.evidence.json('configuration', {view, calls, owners})
    await driver.reopen()
    assert.deepEqual((await driver.api.inspect(execution, context.signal)).outcome, view.outcome)
    assert.deepEqual((await driver.api.calls(execution, context.signal)).calls.map(call => call.id), calls.calls.map(call => call.id))
    await context.evidence.json('acceptance', {passed: true})
  },
  graders: [trajectory, {id: 'request-configuration', version: '1', required: true, async assess(evidence) {
    const result = await evidence.json<{passed: boolean}>('acceptance')
    return {status: result.passed ? 'pass' : 'fail', explanation: 'Recorded classifier decisions select distinct live request/stream bindings; Tool masking follows actual completed turns. Reopening preserves exactly the original call identities.', evidence: ['acceptance', 'configuration', 'history.bundle']}
  }}],
})
