import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {models} from '../composition/models.ts'
import {composeRoutines} from '../composition/native.ts'
import {parseRoutine} from '../native/parse.ts'
import {setup,limits} from './helpers.ts'
import {replayContinuation} from '../adapters/models/chat.ts'
import type {GenerationTurn} from '../machine/models/generation.ts'

// The first proposal never reaches the tool. Its next representation must pass
// a provider JSON check so the ordinary native feedback loop can correct it.
test('rejected JSON arguments cannot poison the next provider request or execute a fabricated replacement', async t => {
  let requests=0, effects=0
  const invalid='{"value":'
  const catalog=models([new OpenRouterComponent(), new AnthropicComponent()],{openrouter:'fixture'},async(_url,init)=>{
    const body=JSON.parse(String(init?.body));requests++
    for(const message of body.messages)for(const call of message.tool_calls??[]) JSON.parse(call.function.arguments)
    if(requests===2){
      const assistant=body.messages.find((m:any)=>m.tool_calls)
      assert.deepEqual(JSON.parse(assistant.tool_calls[0].function.arguments),{invalid_json_arguments:invalid})
      assert.match(body.messages.find((m:any)=>m.role==='tool').content,/valid JSON/)
    }
    return Response.json({choices:[{finish_reason:requests<3?'tool_calls':'stop',message:requests<3
      ? {role:'assistant',content:null,tool_calls:[{id:'proposal-'+requests,type:'function',function:{name:'record',arguments:requests===1?invalid:'{"value":7}'}}]}
      : {role:'assistant',content:'done'}}]})
  },['openrouter-deepseek-v4.1-flash'])
  const record={id:'record',version:'1',tool:{definition:{name:'record',description:'Record a value',input:{type:'object' as const,properties:{value:{type:'integer' as const}},required:['value'],additionalProperties:false}},
    async execute(){effects++;return {isError:false,content:'saved'}}}}
  const source=parseRoutine('---\nname: witness\ndescription: Correct malformed proposals\nmodel: {select: {operation: generation}}\ntools: [record]\n---\nRecord and finish.')
  const routine=composeRoutines([source],catalog,[record],[...catalog.bindings.map(b=>b.id),'record']).routines[0]!
  const {control}=await setup([...catalog.bindings,record,routine.binding]);t.after(()=>control.close())
  const id=await control.start('witness','work',routine.permissions,limits)
  assert.deepEqual(await control.run(id),{status:'completed',content:'done'})
  assert.equal(effects,1);assert.equal(requests,3)
  const original=(await control.details(id)).calls[0]!.outcome!.content as any
  assert.equal(original.continuation.tool_calls[0].function.arguments,invalid,'Native received representation remains exact')
  const turn={response:original,results:[{id:'proposal-1',outcome:{status:'completed',content:'not a rejection'}}]} as GenerationTurn
  assert.throws(()=>replayContinuation(turn),/recorded rejection/)
})

test('portable replay sends public exchanges natively across providers without opaque continuation', () => {
  const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: 'fixture', anthropic: 'fixture'},
    async () => {throw new Error('Preparation must not perform IO')}, ['openrouter-deepseek-v4.1-flash', 'anthropic-haiku'])
  const turn: GenerationTurn = {replay: 'portable', response: {status: 'tool_calls', text: 'Recorded action',
    calls: [{id: 'call-1', name: 'record', args: ['exact', {value: 7}]}], continuation: {opaque: 'private-provider-state'}, usage: {}, metadata: null},
    results: [{id: 'call-1', outcome: {status: 'completed', content: {saved: true}}}]}
  const original = JSON.stringify(turn)
  const resolve = (provider: string) => catalog.resolve({provider, id: provider === 'openrouter' ? 'deepseek/deepseek-v4.1-flash' : 'claude-haiku-4-5-20251001'},
    {operation: 'generation', tools: false, structured_output: false})
  for (const provider of ['openrouter', 'anthropic']) {
    const model = resolve(provider)
    const request = model.generation.prepare({instructions: 'Continue from completed work.', input: 'task', tools: [], turns: [turn]}, model.settings, true) as any
    const text = JSON.stringify(request)
    assert.ok(!text.includes('private-provider-state') && !text.includes('recorded_exchange'))
    const messages = request.body.messages as any[]
    const assistant = messages.find(message => message.role === 'assistant')
    if (provider === 'openrouter') {
      assert.deepEqual(assistant, {role: 'assistant', content: 'Recorded action', tool_calls: [{id: 'call-1', type: 'function',
        function: {name: 'record', arguments: JSON.stringify({input: ['exact', {value: 7}]})}}]})
      assert.equal(messages.find(message => message.role === 'tool').tool_call_id, 'call-1')
    } else {
      assert.deepEqual(assistant, {role: 'assistant', content: [{type: 'text', text: 'Recorded action'},
        {type: 'tool_use', id: 'call-1', name: 'record', input: {input: ['exact', {value: 7}]}}]})
      assert.ok(messages.some(message => Array.isArray(message.content) && message.content.some((block: any) => block.type === 'tool_result' && block.tool_use_id === 'call-1')))
    }
    const {replay, ...native} = turn
    assert.throws(() => model.generation.prepare({instructions: 'Continue.', tools: [], turns: [native]}, model.settings), /continuation/)
  }
  assert.equal(JSON.stringify(turn), original)
  // A recorded screenshot travels as model media in its own tool result.
  const image = {mediaType: 'image/png', raw: Buffer.from('png-bytes').toString('base64')}
  const pictured: GenerationTurn = {...turn, results: [{id: 'call-1', outcome: {status: 'completed', content: {parts: [{text: 'Page state'}, image]}}}]}
  const model = resolve('openrouter')
  const request = JSON.stringify(model.generation.prepare({instructions: 'Continue.', input: 'task', tools: [], turns: [pictured]}, model.settings, true))
  assert.ok(request.includes('image_url') && !request.includes('"raw"'), 'The image travels as model media, not as nested JSON')
})


test('portable replay keeps historical UI file descriptors as text rather than new model attachments', () => {
  const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: 'fixture', anthropic: 'fixture'},
    async () => {throw new Error('Source continuation must not perform IO')}, ['openrouter-deepseek-v4.1-flash', 'anthropic-haiku'])
  const part = {mediaType: 'video/mp4', url: 'https://fixture.invalid/already-generated.mp4'}
  const turn: GenerationTurn = {replay: 'portable', response: {status: 'tool_calls', text: 'The finished video',
    calls: [{id: 'original-ui-call', name: 'machine.ui.publish', args: {document: {spec: {elements: {main: {props: {reference: {kind: 'file', part}}}}}}}}],
    continuation: {opaque: 'original-provider-state'}, usage: {}, metadata: null},
    results: [{id: 'original-ui-call', outcome: {status: 'completed', content: {published: true, descriptor: part}}}]}
  const original = JSON.stringify(turn)
  for (const provider of ['openrouter', 'anthropic']) {
    const model = catalog.resolve({provider, id: provider === 'openrouter' ? 'deepseek/deepseek-v4.1-flash' : 'claude-haiku-4-5-20251001'},
      {operation: 'generation', tools: false, structured_output: false})
    const request = JSON.stringify(model.generation.prepare({instructions: 'Continue.', input: 'task', tools: [], turns: [turn]}, model.settings, true))
    assert.ok(request.includes('already-generated.mp4'))
    assert.ok(!request.includes('video_url') && !request.includes('image_url') && !request.includes('original-provider-state'))
  }
  assert.equal(JSON.stringify(turn), original, 'Preparing replay must preserve the original recorded exchange')
})
