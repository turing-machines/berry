import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import type {TestContext} from 'node:test'
import {HostComponents} from '../../composition/components.ts'
import {buildAssembly, openAssembly, startAssembly} from '../../composition/assembly.ts'
import {buildFile} from '../../composition/build.ts'
import {Host} from '../../composition/host.ts'
import {SystemClock} from '../../adapters/clock/system.ts'
import {setTimeout as delay} from 'node:timers/promises'
import {modelCalls, offeredTools} from './model-calls.ts'
import type {Json} from '../../machine/memory/value.ts'
import type {CodeRuntime} from '../../machine/code.ts'
import {testLog} from '../diagnostics.ts'

export type Role = 'agent_builder' | 'develop' | 'verify' | 'conclude'
type Reply = Readonly<{call: string; args?: Json; say?: string}> | Readonly<{answer: Json}>
export type Script = Readonly<{
  // A reply may wait, as a slow model does, so a journey can act while the turn runs.
  conversation?: (text: string) => Reply | Promise<Reply> | undefined
  // One reply per model request of a worker position. The request's own text is supplied for assertions.
  develop: (round: number, text: string, request: any) => Reply | Promise<Reply>
  verify: (round: number, text: string, request: any) => Reply | Promise<Reply>
  conclude?: (text: string) => Reply
  // The scheduled continuation, when a test invokes it.
  // The delivery classifier's decisions, in order.
  evaluate: readonly string[]
}>

let assembly: Promise<Uint8Array> | undefined

// The shipped focused assembly, real Tools and real native connections; only
// inference is scripted. This proves the composition's mechanics, never the
// quality of a model's decisions.
export async function builderMachine(t: Pick<TestContext, 'after'>, script: Script, options: Readonly<{calls?: number; handoff?: boolean; runtime?: CodeRuntime}> = {}) {
  const log = testLog()
  const directory = mkdtempSync(join(tmpdir(), 'berry-builder-flow-')), path = join(directory, 'machine.sqlite')
  const workspace = join(directory, 'workspace')
  mkdirSync(workspace, {recursive: true})
  const host = await new HostComponents({workspace, state: path, environment: {PATH: process.env.PATH ?? '/usr/bin:/bin'}}, undefined, undefined, undefined, undefined, undefined, log).open()
  const rounds: Record<Role, number> = {agent_builder: 0, develop: 0, verify: 0, conclude: 0}
  const seen: {role: Role | 'evaluate'; text: string}[] = []
  const failures: string[] = []
  let decisions = 0
  const opened = await openAssembly(path, await (assembly ??= buildAssembly(fileURLToPath(new URL('../../examples/machines/agent-builder/machine.yaml',import.meta.url)))), host,
    {openrouter: 'controlled-builder-flow'}, async (_url, init) => {
      try {
      const request = JSON.parse(String(init!.body))
      if ('questions' in request) {
        const decision = script.evaluate[decisions++]
        assert.ok(decision, 'No scripted delivery decision remains')
        seen.push({role: 'evaluate', text: JSON.stringify(request.state)})
        return Response.json({model: request.model, usage: {input_tokens: 10, output_tokens: 1},
          answers: Object.fromEntries(Object.entries(request.questions as Record<string, {criteria: Record<string, string>}>).map(([name, question]) => {
            assert.ok(Object.hasOwn(question.criteria, decision), 'The scripted decision is not an offered alternative: ' + decision)
            return [name, {type: 'choice', choice: decision, confidence: 1,
              probabilities: Object.fromEntries(Object.keys(question.criteria).map(label => [label, label === decision ? 1 : 0]))}]
          }))})
      }
      const names: string[] = (request.tools ?? []).map((tool: any) => tool.function.name)
      const offered = offeredTools(names)
      // External Tools follow the caller's grants throughout the workflow. Identify
      // a scripted position by its authored instructions, never by missing grants.
      const instructions = request.messages.find((message: any) => message.role === 'system')?.content
      const positions = ([['agent_builder', 'You are Agent Builder.'], ['develop', 'You build what the goal asks for'],
        ['verify', 'You are the independent observer.'], ['conclude', 'Write the final report of a development round']] as const)
        .filter(([, prefix]) => typeof instructions === 'string' && instructions.startsWith(prefix))
      assert.equal(positions.length, 1, 'The controlled provider must identify one authored workflow position')
      const role: Role = positions[0]![0]
      // Allowance notices are not exchanges; the script reads the exchange itself.
      const {messages, pending} = modelCalls(request.messages.filter((message: any) =>
        !(typeof message.content === 'string' && message.content.startsWith('Allowance:'))))
      const text = JSON.stringify(messages)
      seen.push({role, text})
      assert.ok(seen.length < 120, 'Controlled provider did not converge')
      let reply: Reply
      if (role === 'agent_builder') {
        const last = messages.at(-1)!
        // A checkpoint result names a position and carries its input; the conversation continues it by the call's ID alone.
        const result = last.role === 'tool' ? (() => { try { return JSON.parse(last.content) } catch { return undefined } })() : undefined
        const checkpoint = result?.status === 'failed' && String(result.content?.reason ?? '').startsWith('Call allowance exhausted') && result.content.position
          || result?.status === 'deadline' && result.content?.position || result?.status === 'checkpoint' && result.checkpoint?.position
        reply = await script.conversation?.(String(messages.findLast((message: any) => message.role === 'user')?.content ?? '')) ?? (pending.size ? {answer: 'Working.'}
          : checkpoint
            ? (assert.ok(typeof last.callId === 'string', 'The notification names the call'),
              options.handoff ? {call: 'handoff', args: {call: last.callId, name: 'sample', at: Date.now()}} : {call: 'resume', args: {call: last.callId}})
          : last.role === 'tool' ? {answer: last.content}
          : {call: 'develop', args: {goal: messages.findLast((message: any) => message.role === 'user')!.content}})
      } else if (role === 'conclude') reply = (script.conclude ?? (() => { throw new Error('Unexpected conclude request') }))(text)
      else {
        // A position's first request has no assistant turn yet; count rounds by those first requests.
        if (!messages.some((message: any) => message.role === 'assistant')) rounds[role]++
        reply = await script[role](rounds[role], text, request)
      }
      const message = 'answer' in reply
        ? {role: 'assistant', content: typeof reply.answer === 'string' ? reply.answer : JSON.stringify(reply.answer)}
        : {role: 'assistant', content: reply.say ?? null, tool_calls: [{index: 0, id: 'call-' + seen.length, type: 'function',
          function: {name: offered.name(reply.call), arguments: JSON.stringify(reply.args ?? {})}}]}
      const finish_reason = 'answer' in reply ? 'stop' : 'tool_calls', usage = {prompt_tokens: 100, completion_tokens: 10}
      if (!request.stream) return Response.json({choices: [{finish_reason, message}], usage})
      return new Response(`data: ${JSON.stringify({id: 'fixture', choices: [{index: 0, delta: message, finish_reason}], usage})}\n\ndata: [DONE]\n\n`,
        {headers: {'content-type': 'text/event-stream'}})
      } catch (error) {
        failures.push(String(error))
        return Response.json({error: 'Controlled provider assertion failed'}, {status: 400})
      }
    }, options.runtime ?? host.code, undefined, host.files, undefined, log)
  const {machine} = opened
  // The ordinary Host drives accepted work exactly as it does for a served machine.
  // As a served machine does, components release before History closes: a
  // service the builder left running still records its stop.
  const server = new Host(machine, {limits: opened.assembly.limits, token: 'controlled-builder-flow-owner-token-0000'}, new SystemClock(), undefined, undefined, undefined, log, () => host.release(machine))
  await server.listen()
  t.after(async () => { await server.close(); await host.close(); rmSync(directory, {recursive: true, force: true}) })
  assert.equal(await startAssembly(machine, opened.assembly, Date.now()), undefined, 'The focused assembly starts no work by itself')
  // Open the installed builder the way Agents does: one conversation instance of its selected preparation.
  const {timeout, ...budget} = opened.assembly.limits
  const builder = machine.selections.find(item => item.id === opened.assembly.entrySelection?.id)
  assert.ok(builder?.preparation, 'The focused assembly selects its declared Builder package')
  const conversation = await machine.invoke(builder.preparation, 'agent_builder',
    undefined, {...budget, ...(options.calls === undefined ? {} : {calls: options.calls}), deadline: Date.now() + timeout})
  let inputs = 0
  const ask = async (goal: string) => {
    const calls = () => machine.inspect(conversation).calls.filter(item => ['develop', 'resume', 'handoff'].includes(item.target?.definition.name ?? ''))
    const before = calls().length, deadline = Date.now() + 60000
    await machine.send(conversation, {id: 'input-' + ++inputs, content: goal})
    for (;;) {
      const view = machine.inspect(conversation), call = calls()[before], last = calls().at(-1)
      // Finished development, its completion consumed and the conversation idle again. A checkpoint
      // may have been continued through resume; the last continuation's result is the development's.
      if (call?.outcome && last?.outcome && view.status === 'idle' && view.calls.indexOf(last) < view.calls.length - 1) {
        const outcome = await machine.outcome(last.outcome)
        const content = outcome.content as {status?: string; result?: Json; checkpoint?: Json; outcome?: Json}
        if (last.target?.definition.name !== 'resume' || last.outcome.status !== 'completed') return outcome
        return content.status === 'completed' ? {status: 'completed' as const, content: content.result!} : content.status === 'failed' ? content.outcome as typeof outcome
          : {status: 'failed' as const, content: {reason: 'Call allowance exhausted before inference', ...(content.checkpoint as object)}}
      }
      assert.equal(view.outcome, null, 'The builder conversation terminated: ' + JSON.stringify({outcome: view.outcome, failures}))
      assert.ok(Date.now() < deadline, 'The controlled development did not finish: ' + seen.map(item => item.role).join(','))
      await delay(10)
    }
  }
  // A real accepted preparation that an accepted decision can install.
  const sample = async (prefix = '') => {
    const source = join(directory, 'sample')
    mkdirSync(source, {recursive: true})
    writeFileSync(join(source, 'package.yaml'), "kind: agent\nname: test/delivered-sample\nversion: \"1\"\ntitle: Delivered sample\ndescription: Echo the supplied text.\nentry: delivered_sample\n")
    writeFileSync(join(source, 'delivered_sample.md'), '---\nname: delivered_sample\ndescription: Return the supplied text.\nlanguage: javascript\ninput:\n  type: string\n---\nexport default function(input) { return '+JSON.stringify(prefix)+' + input }\n')
    return machine.prepare(await buildFile(join(source, 'package.yaml')), [])
  }
  const installs = () => machine.executions.flatMap(execution => machine.inspect(execution.id).calls)
    .filter(call => call.target?.definition.name === "machine.package.select")
  const schedules = host.channels(machine).find(resource => resource.name === 'schedules')!
  return {machine, builder, conversation, ask, sample, seen, installs, schedules, ui: host.channels(machine).find(resource => resource.name === 'ui')!, channels: host.channels(machine), server, directory, limits:opened.assembly.limits}
}

const root = 'sha256:' + 'c'.repeat(64)
export const candidate = (selection: Json = {id: 'sample', version: 0, root}): Json => ({summary: 'Candidate retained.',
  artifacts: [{root: selection && typeof selection === 'object' && 'root' in selection ? selection.root : root, kind: 'prepared'}],
  services: [], schedules: [], selection, plan: [{item: 'The requested routine answers.', status: 'done', note: 'checked'}], verification: [], limitations: []})
export const observation = (status: 'passed' | 'failed' | 'not_observed', evidence: string, report: 'completed' | 'incomplete' = 'completed'): Json => ({summary: evidence,
  coverage: [{requirement: 'Returns the supplied text.', status, evidence}], limitations: [], status: report})
