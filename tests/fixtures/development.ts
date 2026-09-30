import {modelCalls} from './model-calls.ts'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { components } from '../../composition/components.ts'
import { buildAssembly, openAssembly, startAssembly } from '../../composition/assembly.ts'

// Actual shipped assembly, tools, guest code and SDK; only inference is controlled.
export async function developmentFixture(path: string, bytes = buildAssembly('assemblies/assistant.yaml')) {
  const workspace = join(dirname(path), 'workspace')
  mkdirSync(workspace, { recursive: true })
  const host = await components({ workspace, state: path, environment: { PATH: process.env.PATH ?? '/usr/bin:/bin' } })
  const requests: { model: string; stream?: boolean; messages: any[]; tools?: any[] }[] = []
  try {
    const opened = await openAssembly(path, bytes, host.bind, { openrouter: 'controlled-development-witness' }, async (_url, init) => {
      const request = JSON.parse(init!.body as string) as typeof requests[number]
      if ('questions' in request) {
        const classification = request as unknown as {model: string; questions: Record<string, {criteria: Record<string, string>}>;
          state: {input: {evidence: {id: string; content: unknown}[]}}}
        assert.equal(classification.model, 'typesafe/jev-1.13')
        if (!('decision' in classification.questions)) assert.ok(classification.state.input.evidence.some(item => item.id.includes('/source:') && JSON.stringify(item.content).includes('format_note')))
        requests.push(request)
        return Response.json({model: classification.model, answers: Object.fromEntries(Object.entries(classification.questions)
          .map(([name, question]) => {
            const choice = name === 'decision' ? 'completed' : name === 'reason' ? 'goal_met' : 'complete'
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
      assert.equal(request.model, 'deepseek/deepseek-v4.1-flash')
      requests.push(request)
      assert.ok(requests.length <= 70, 'Controlled journey exceeded its inference allowance')
      const {messages, pending} = modelCalls(request.messages.filter(message => !(typeof message.content === 'string' && message.content.startsWith('Execution budget remaining'))))
      if (pending.size) return answer('Waiting for accepted work.')
      const last = messages.at(-1)!
      const text = messages.findLast(message => message.role === 'user')!.content as string
      if (request.tools?.some(tool => tool.function.name === 'developer_request')) {
        if (last.role !== 'tool') {
          return call('developer_request', {}, 'Checking the requested agent.')
        }
        const result = JSON.parse(last.content)
        assert.equal(result.done, true)
        return answer(result.report.summary)
      }
      if (!request.tools?.some(tool => tool.function.name === 'build_agent')) {
        assert.ok(request.tools?.some(tool => tool.function.name === 'format_note'))
        return last.role === 'tool' ? answer(last.content) : call('format_note', { input: text })
      }
      const revision = text.includes('Revise') ? 'second' : 'first'
      if (last.role === 'user') {
        assert.ok(request.tools?.some(tool => tool.function.name === 'write_stdin'), 'The builder must be able to continue its process sessions')
        assert.ok(request.tools?.some(tool => tool.function.name === 'browser_handle_dialog'), 'The builder must be able to answer browser dialogs')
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
        return call('build_agent', { entry: 'notebook', sources: [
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
      ] })
      }
      if (previous === 'build_agent') return call('prepare_agent', { root: result.root })
      if (previous === 'prepare_agent') {
        const schema = request.tools!.find(tool => tool.function.name === 'start_agent').function.parameters
        assert.equal(schema.properties.input.type, undefined, 'The plain dialect preserves the arbitrary JSON invocation contract')
        return call('start_agent', { root: result.root, entry: 'notebook', input: 'trial' })
      }
      if (result.waitingInput && result.output?.type === 'response.completed') {
        assert.equal(result.outcome, null, 'A completed answer does not terminate a conversation')
        assert.equal(result.output.response.content, `${revision}: TRIAL`)
        const installation = messages.findLast((message, index) => message.role === 'tool'
          && messages[index - 1]?.tool_calls?.[0]?.function.name === 'prepare_agent')
        assert.ok(installation)
        const root = JSON.parse(installation.content).root
        const builder = opened.machine.executions.findLast(execution => execution.target.definition.name === 'developer_build')!
        const input = await opened.machine.value(builder.input!) as {previous?: {installations?: string[]}}
        const prior = input.previous?.installations?.[0]
        const selection = opened.machine.selections.find(item => item.root === prior)
        return answer(JSON.stringify({ summary: `Verified notebook ${revision} revision.`,
          installations: [root], tests: [result.executionId], selections: [{id: selection?.id ?? root, version: selection?.version ?? 0, root}] }))
      }
      assert.ok(!result.outcome, JSON.stringify(result))
      return call('inspect_agent', { target: result.executionId })
    }, host.code, host.environment, host.files)
    const executionId = await startAssembly(opened.machine, opened.assembly, Date.now())
    return { ...opened, executionId, requests, host, bytes }
  } catch (error) { await host.close(); throw error }
}
