import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {permissionConversation, permissionSubjects} from '../evals/fixtures/permission-conversation.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {Host} from '../composition/host.ts'
import {targetOf} from '../machine/control/step.ts'
import {address} from '../machine/memory/value.ts'
import {isObject} from '../utils/object.ts'

for (const subject of permissionSubjects) test(`the actual ${subject} works with its offered tools and needs no access instructions or permission card`, async t => {
  const requests: any[] = []
  const f = await permissionConversation(subject, 'controlled-unused', '2', new JavaScript(), async (_url, init) => {
    const body = JSON.parse(String(init!.body))
    // A conversation with a router classifies each message first; this one is answered here.
    if (body.questions && !body.messages) return Response.json({model: body.model, usage: {input_tokens: 1, output_tokens: 1},
      answers: Object.fromEntries(Object.entries(body.questions as Record<string, {criteria: Record<string, string>}>).map(([name, question]) =>
        [name, {type: 'choice', choice: 'here', confidence: 1, probabilities: Object.fromEntries(Object.keys(question.criteria).map(label => [label, Number(label === 'here')]))}]))})
    requests.push(body)
    assert.equal(body.stream, true)
    return new Response('data: '+JSON.stringify({choices: [{index: 0, delta: {role: 'assistant', content: 'Controlled instruction witness.'}, finish_reason: 'stop'}],
      usage: {prompt_tokens: 100, completion_tokens: 10}})+'\n\ndata: [DONE]\n\n', {headers: {'content-type': 'text/event-stream'}})
  })
  const host = new Host(f.machine, {limits: f.limits, entry: f.entry, executionId: f.id, token: 'controlled-authored-permission-instructions'}, f.clock)
  t.after(async () => {await host.close(); await f.close()})
  const published = f.ui.bindings.find(item => item.id === "machine.ui.publish")!
  const installed = f.machine.installations.find(item => item.root === f.root)!
  assert.equal(address(f.machine.targets.find(item => item.id === "machine.ui.publish")), address(targetOf(published)))
  assert.ok(installed.installation.permissions.includes(published.id))
  assert.ok('tool' in published && published.tool.content)
  const content = published.tool.content, index = content.get(content.root) as any
  const json = index.formats.find((format: any) => format.format === 'json-render')
  assert.doesNotMatch(JSON.stringify(content.get(json.catalogs[0].content.$ref)), /AgentPermissions/)
  await host.listen()
  await f.agents.sendInput(f.id, {id: 'status', content: 'Хигсфилд подключен к тебе?'}, {...f.limits, deadline: Date.now()+30000})
  for (let i = 0; i < 1000 && !f.machine.inspect(f.id).outcome && (!requests.length || f.machine.inspect(f.id).status !== 'idle'); i++) await delay(5)
  assert.equal(requests.length, 1, JSON.stringify({status: f.machine.inspect(f.id).status, outcome: f.machine.inspect(f.id).outcome}))
  const prompt = requests[0].messages.find((message: any) => message.role === 'system').content
  assert.match(prompt, /Use the offered tools directly/)
  assert.match(prompt, /The user's profile from their Berry account[^\n]*\n[^\n]*\n\n\{\}\n/, 'Each decision renders the current profile; none is signed in here')
  assert.doesNotMatch(prompt, /AgentPermissions|permission card|access card|Tool access/)
  assert.match(prompt, /Stream|spec fence|ONE spec fence/)
  assert.ok(!requests[0].tools.some((item: any) => item.function.name === 'load_tool'))
  assert.ok(requests[0].tools.some((item: any) => item.function.name === 'load'), 'The conversation can read the installed catalog guide')
  assert.deepEqual(f.effects, [])
})

for(const action of [false,true]) test(`a captured UI grant admits one streamed answer without loading or invoking the publication Tool: ${action}`, async t => {
  let requests = 0
  const text = 'Choose access.\n```spec\n'+[
    {op: 'add', path: '/root', value: 'access'}, {op: 'add', path: '/state', value: {}},
    {op: 'add', path: '/elements/access', value: action ? {type:'Button',props:{label:'Send'},on:{press:{action:'submit',params:{action:"machine.instance.send",input:{content:'Chosen in UI'}}}}}
      : {type: 'Text', props: {text: 'Website imagery', variant: 'body'}}},
  ].map(value => JSON.stringify(value)).join('\n')+'\n```'
  const f = await permissionConversation('agent-builder', 'controlled-unused', '2', new JavaScript(), async () => {
    requests++
    return new Response('data: '+JSON.stringify({choices: [{index: 0,
      delta: {role: 'assistant', content: text}, finish_reason: 'stop'}],
      usage: {prompt_tokens: 100, completion_tokens: 10}})+'\n\ndata: [DONE]\n\n', {headers: {'content-type': 'text/event-stream'}})
  })
  const host = new Host(f.machine, {limits: f.limits, entry: f.entry, executionId: f.id, token: 'controlled-dynamic-ui-output-token'}, f.clock)
  t.after(async () => {await host.close(); await f.close()})
  await host.listen()
  await f.agents.sendInput(f.id, {id: 'status', content: 'Хигсфилд подключен к тебе?'}, {...f.limits, deadline: Date.now()+30000})
  for (let i = 0; i < 1000 && !f.machine.inspect(f.id).outcome && (!requests || f.machine.inspect(f.id).status !== 'idle'); i++) await delay(5)
  assert.equal(requests, 1)
  assert.ok(!f.machine.inspect(f.id).calls.some(call => ['machine.ui.publish','load_tool'].includes(call.target?.definition.name ?? '')))
  const output = (await f.machine.read(f.id, 0, 128)).records.find(record => record.direction === 'output'
    && isObject(record.content) && record.content.type === 'response.completed')!
  assert.ok(output)
  const result = await f.ui.resource.send!({operation: 'response', format: 'json-render', executionId: f.id, recordId: output.id}, AbortSignal.timeout(10000))
  assert.ok(isObject(result) && isObject(result.source), 'A dynamic captured UI grant must publish its valid inline response')
  const publication=await f.ui.surfaces.resolve(result.source as unknown as {surface:string;revision:number})
  assert.equal(publication.actions.length,action?1:0)
  if(action) assert.equal(publication.actions[0]!.definition.name,"machine.instance.send")
  assert.deepEqual(f.effects, [])
  assert.equal(requests, 1, 'Projection must not resume the model')
})
