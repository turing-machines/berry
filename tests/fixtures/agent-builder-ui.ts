import {simplePlan} from './agent-builder.ts'
import {encode} from '../../machine/memory/value.ts'
import {modelCalls} from './model-calls.ts'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import {stringify} from 'yaml'
import { dirname, join } from 'node:path'
import { components } from '../../composition/components.ts'
import { buildAssembly, openAssembly, startAssembly } from '../../composition/assembly.ts'

// Actual shipped assembly, tools, guest code and SDK; only inference is controlled.
export async function agentBuilderFixture(path: string, bytes?: Uint8Array) {
  bytes ??= await buildAssembly('assemblies/assistant.yaml')
  const workspace = join(dirname(path), 'workspace')
  mkdirSync(workspace, { recursive: true })
  const host = await components({ workspace, state: path, environment: { PATH: process.env.PATH ?? '/usr/bin:/bin' } })
  const requests: { model: string; stream?: boolean; messages: any[]; tools?: any[] }[] = []
  try {
    const opened = await openAssembly(path, bytes, host.bind, { openrouter: 'controlled-development-witness' }, async (_url, init) => {
      const request = JSON.parse(init!.body as string) as typeof requests[number]
      if ('questions' in request) {
        const classification = request as unknown as {model: string; questions: Record<string, {criteria: Record<string, string>}>;
          state: {input: {phase: string; material?: unknown[]}}}
        assert.equal(classification.model, 'typesafe/jev-1.13')
        if (classification.state.input.phase === 'source') assert.match(JSON.stringify(classification.state.input.material), /format_note/)
        requests.push(request)
        return Response.json({model: classification.model, answers: Object.fromEntries(Object.entries(classification.questions)
          .map(([name, question]) => {
            const choice = '0'
            return [name, {type: 'choice', choice, confidence: 1,
              probabilities: Object.fromEntries(Object.keys(question.criteria).map(label => [label, label === choice ? 1 : 0]))}]
          })),
          usage: {input_tokens: 100, output_tokens: 10}})
      }
      const completion = (message: Record<string, any>, finish_reason: string) => {
        const usage = { prompt_tokens: 100, completion_tokens: 20 }
        if (!request.stream) return Response.json({ choices: [{ finish_reason, message }], usage })
        const delta = { ...message, ...(message.tool_calls ? { tool_calls: message.tool_calls.map((call: object, index: number) => ({ ...call, index })) } : {}) }
        return new Response(`data: ${JSON.stringify({ id: 'fixture', choices: [{ index: 0, delta, finish_reason }], usage })}\n\ndata: [DONE]\n\n`,
          { headers: { 'content-type': 'text/event-stream' } })
      }
      const call = (name: string, args: unknown, content: string | null = null) => completion({ role: 'assistant', content,
        tool_calls: [{ id: 'tool-call', type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls')
      const answer = (text: string) => completion({ role: 'assistant', content: text }, 'stop')
      assert.equal(request.model, 'openai/gpt-6-luna')
      requests.push(request)
      assert.ok(requests.length <= 100, 'Controlled journey exceeded its inference allowance')
      const {messages, pending} = modelCalls(request.messages.filter(message => !(typeof message.content === 'string' && message.content.startsWith('Execution budget remaining'))))
      if (pending.size) return answer('Waiting for accepted work.')
      const last = messages.at(-1)!
      const text = messages.findLast(message => message.role === 'user')!.content as string
      const selected = (name: string, key: string) => {
        const execution = opened.machine.executions.findLast(item => item.target.definition.name === name)!
        const read = opened.machine.inspect(execution.id).calls.find(call => call.target?.definition.name === 'get_context')!
        const value = (read.outcome!.content as any).values['$.parent.input.' + key]
        const instructions = request.messages.find(message => message.role === 'system').content
        assert.ok(instructions.includes(typeof value === 'string' ? value : encode(value)), 'Selected data must reach the actual model input')
        return value
      }
      if (request.tools?.some(tool => tool.function.name === 'develop')) {
        if (last.role !== 'tool') {
          return call('develop', {}, 'Checking the requested agent.')
        }
        const result = JSON.parse(last.content)
        assert.equal(result.done, true)
        return answer(result.report.summary)
      }
      const names = request.tools?.map(tool => tool.function.name) ?? []
      if (names.includes('inspect_agent') && !names.includes('build_agent') && !names.includes('start_agent')) {
        const plan = simplePlan()
        plan.components[0]!.contract = 'Notebook conversation delegates formatting to a code routine.'
        plan.requirements[0]!.description = 'The complete notebook and formatter implement the exact requested prefix.'
        plan.requirements[1]!.description = 'Notebook returns the prefixed uppercase user input.'
        plan.requirements[1]!.procedure = 'Start notebook with trial and inspect its completed conversation response.'
        return answer(JSON.stringify(plan))
      }
      if (names.includes('browser_take_screenshot')) {
        const verifier = opened.machine.executions.findLast(execution => execution.target.definition.name === 'verify_requirement')!
        const scope = await opened.machine.value(verifier.input!) as any
        if (last.role !== 'tool') return call('start_agent', {root: scope.artifacts[0].root, entry: 'notebook', input: 'trial'})
        const observed = JSON.parse(last.content)
        assert.equal(observed.error, undefined, JSON.stringify(observed))
        if (observed.waitingInput && observed.output?.type === 'response.completed') {
          assert.equal(observed.output.response.content, selected('verify_requirement', 'goal').includes('Revise') ? 'second: TRIAL' : 'first: TRIAL')
          return answer(JSON.stringify({summary: 'Observed the expected notebook response.', tests: [observed.executionId], limitations: []}))
        }
        return call('inspect_agent', {target: observed.executionId})
      }
      if (!names.includes('build_agent')) {
        assert.ok(request.tools?.some(tool => tool.function.name === 'format_note'))
        return last.role === 'tool' ? answer(last.content) : call('format_note', { input: text })
      }
      const revision = selected('implement_change', 'goal').includes('Revise') ? 'second' : 'first'
      if (last.role === 'user') {
        assert.ok(request.tools?.some(tool => tool.function.name === 'write_stdin'), 'The builder must be able to continue its process sessions')
        return call('exec', {command: process.execPath, args: ['-e',
          "process.stdout.write('ready\\n');let input='';process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>input+=chunk);process.stdin.on('end',()=>process.stdout.write('done:'+input));"], yield_time_ms: 0})
      }
      assert.equal(last.role, 'tool')
      const result = JSON.parse(last.content)
      assert.equal(result.error, undefined)
      const previous = messages.findLast(message => message.tool_calls)?.tool_calls[0].function.name
      if (previous === 'exec') {
        assert.equal(result.state, 'running')
        return call('write_stdin', {session_id: result.session_id, after: result.cursor, chars: 'pipeline', end: true, yield_time_ms: 1000})
      }
      if (previous === 'write_stdin') {
        if (result.state === 'running') return call('write_stdin', {session_id: result.session_id, after: result.cursor, yield_time_ms: 1000})
        assert.equal(result.exitCode, 0)
        const output = messages.filter((message, index) => message.role === 'tool'
          && messages[index - 1]?.tool_calls?.[0]?.function.name === 'write_stdin')
          .map(message => JSON.parse(message.content).stdout).join('')
        assert.match(output, /done:pipeline/)
        const sources = [
        { path: 'main.md', content: `---
name: notebook
description: Notebook ${revision} revision.
conversation: true
model: {select: {operation: generation}, max_output_tokens: 256}
tools: [format_note]
port: {input: true, output: true, limits: {messages: 128, bytes: 1048576, pending: 8}}
---
Call format_note with the supplied text. Return its result unchanged.` },
        { path: 'format.md', content: `---
name: format_note
description: Format a note deterministically.
language: javascript
input: {type: string}
---
export default function(input) { return '${revision}: ' + input.toUpperCase() }` },
        ]
        // Controlled author fixture writes the same files a model would create;
        // compilation still runs through the real workspace manifest Tool.
        const project = join(workspace, revision)
        mkdirSync(project, {recursive: true})
        for (const source of sources) writeFileSync(join(project, source.path), source.content)
        writeFileSync(join(project, 'berry.yaml'), stringify({entry: 'notebook'}))
        return call('build_agent', {manifest: revision + '/berry.yaml'})
      }
      if (previous === 'build_agent') return call('prepare_agent', { root: result.root })
      if (previous === 'prepare_agent') {
        const prior = selected('implement_change', 'previous').artifacts?.[0]?.root
        const selection = opened.machine.selections.find(item => item.preparation === prior)
        return answer(JSON.stringify({decision: 'ready', summary: 'Prepared notebook ' + revision + ' revision.',
          artifacts: [{component: 'worker', root: result.root, sources: ['notebook', 'format_note'], resources: []}],
          services: [], selections: [{id: selection?.id ?? 'notebook', version: selection?.version ?? 0, root: result.root}]}))
      }
      throw new Error('Unexpected controlled implementation step: ' + previous)
    }, host.code, host.environment, host.files)
    const executionId = await startAssembly(opened.machine, opened.assembly, Date.now())
    return { ...opened, executionId, requests, host, bytes }
  } catch (error) { await host.close(); throw error }
}
