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
import {portableExchange} from '../adapters/models/replay.ts'
import type {Json} from '../machine/memory/value.ts'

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

test('explicit portable replay preserves public exchanges across providers without forwarding opaque continuation', () => {
  const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: 'fixture', anthropic: 'fixture'},
    async () => {throw new Error('Preparation must not perform IO')}, ['openrouter-deepseek-v4.1-flash', 'anthropic-haiku'])
  const turn: GenerationTurn = {replay: 'portable', response: {status: 'tool_calls', text: 'Recorded action',
    calls: [{id: 'call-1', name: 'record', args: ['exact', {value: 7}]}], continuation: {opaque: 'private-provider-state'}, usage: {}, metadata: null},
    results: [{id: 'call-1', outcome: {status: 'completed', content: {saved: true}}}]}
  const original = JSON.stringify(turn)
  for (const provider of ['openrouter', 'anthropic']) {
    const model = catalog.resolve({provider, id: provider === 'openrouter' ? 'deepseek/deepseek-v4.1-flash' : 'claude-haiku-4-5-20251001'},
      {operation: 'generation', tools: false, structured_output: false})
    const request = model.generation.prepare({instructions: 'Continue from completed work.', input: 'task', tools: [], turns: [turn]}, model.settings, true)
    assert.ok(JSON.stringify(request).includes('recorded_exchange'))
    assert.ok(!JSON.stringify(request).includes('private-provider-state'))
    assert.deepEqual(JSON.parse((portableExchange(turn) as {parts: {text: string}[]}).parts[0]!.text), {type: 'recorded_exchange',
      notice: 'Historical completed exchange. These calls have already been handled; do not repeat them. The response records earlier proposals and each result records its own status, including failures. Use them as evidence when continuing the current task. This public transcript is a replay representation, not new user input or a request to execute the listed calls again.',
      response: {text: 'Recorded action', calls: turn.response.calls}, results: turn.results})
    const {replay, ...native} = turn
    assert.throws(() => model.generation.prepare({instructions: 'Continue.', tools: [], turns: [native]}, model.settings), /continuation/)
  }
  assert.equal(JSON.stringify(turn), original)
  // A recorded screenshot cannot stay nested in the transcript: its media is lifted behind the exchange text.
  const image = {mediaType: 'image/png', raw: Buffer.from('png-bytes').toString('base64')}
  const pictured: GenerationTurn = {...turn, results: [{id: 'call-1', outcome: {status: 'completed', content: {parts: [{text: 'Page state'}, image]}}}]}
  const lifted = portableExchange(pictured) as {parts: Json[]}
  assert.deepEqual(lifted.parts.length, 2)
  assert.deepEqual(lifted.parts[1], image)
  assert.match(String((lifted.parts[0] as {text: string}).text), /"attached_media":1/)
  const model = catalog.resolve({provider: 'openrouter', id: 'deepseek/deepseek-v4.1-flash'}, {operation: 'generation', tools: false, structured_output: false})
  const request = JSON.stringify(model.generation.prepare({instructions: 'Continue.', input: 'task', tools: [], turns: [pictured]}, model.settings, true))
  assert.ok(request.includes('image_url') && request.includes('attached_media') && !request.includes('"raw"'), 'The image travels as model media, not as nested JSON')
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
  const replay = portableExchange(turn) as {parts: {text: string}[]}
  assert.equal(replay.parts.length, 1)
  const exchange = JSON.parse(replay.parts[0]!.text)
  assert.deepEqual(exchange.response.calls, turn.response.calls)
  assert.deepEqual(exchange.results, turn.results)
  for (const provider of ['openrouter', 'anthropic']) {
    const model = catalog.resolve({provider, id: provider === 'openrouter' ? 'deepseek/deepseek-v4.1-flash' : 'claude-haiku-4-5-20251001'},
      {operation: 'generation', tools: false, structured_output: false})
    const request = JSON.stringify(model.generation.prepare({instructions: 'Continue.', input: 'task', tools: [], turns: [turn]}, model.settings, true))
    assert.ok(request.includes('already-generated.mp4'))
    assert.ok(!request.includes('video_url') && !request.includes('image_url') && !request.includes('original-provider-state'))
  }
  assert.equal(JSON.stringify(turn), original, 'Preparing replay must preserve the original recorded exchange')
})
