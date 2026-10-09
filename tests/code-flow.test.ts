import {OpenRouterComponent} from '../components/openrouter/component.ts'
import {AnthropicComponent} from '../components/anthropic/component.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {composeRoutines} from '../composition/native.ts'
import { parseRoutine } from '../native/parse.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {evaluator} from '../adapters/code/evaluate.ts'
import {setup,limits,flush,tool} from './helpers.ts'
import {models} from '../composition/models.ts'

test('an opted-in code catalog describes only its captured canonical tools and cannot grant another caller authority',async t=>{
  let invoked=0
  const echo=tool(async args=>{invoked++;return {isError:false,content:args as string}},'echo')
  assert.ok('tool' in echo)
  const hidden=tool(async()=>{throw new Error('Undeclared tool must never run')},'hidden')
  const source=(name:string,catalog:boolean,names:string,body:string)=>parseRoutine(`---\nname: ${name}\ndescription: Captured catalog\nlanguage: javascript\ntools: [${names}]\n${catalog ? 'catalog: true\n' : ''}---\n${body}`)
  const routines=composeRoutines([
    source('allowed',true,'echo','export default async (_,t,c)=>{const first=c.catalog();first[0].description="changed";return {definitions:c.catalog(),result:await t.echo("accepted")}}'),
    source('narrow',true,'','export default (_,t,c)=>{if(c.catalog().length)throw new Error("Widened");return t.echo("forbidden")}'),
    source('old',false,'echo','export default (_,t,c)=>({catalog:typeof c.catalog})'),
  ],new ModelCatalog([]),[echo,hidden],['echo','hidden'],new Map(),false,new Map(),evaluator).routines
  const {control}=await setup([echo,hidden,...routines.map(item=>item.binding)]);t.after(()=>control.close())
  const run=async(name:string)=>{const routine=routines.find(item=>item.binding.id===name)!;return control.run(await control.start(name,null,routine.permissions,limits))}
  assert.deepEqual(await run('allowed'),{status:'completed',content:{definitions:[echo.tool.definition],result:'accepted'}})
  assert.notEqual((await run('narrow')).status,'completed')
  assert.deepEqual(await run('old'),{status:'completed',content:{catalog:'undefined'}})
  assert.equal(invoked,1)
  assert.throws(()=>parseRoutine('---\nname: invalid\ndescription: Invalid catalog\nlanguage: javascript\ncatalog: false\n---\nexport default () => null'),/catalog/)
  assert.throws(()=>evaluator.compile('export default()=>null',{catalog:[{name:'large',description:'x'.repeat(1048576)}]}),/source limit/)
})

test('a schema-free code result reaches generation as exact input; textual JSON stays text on return', async t => {
  const value = {items: [1, false, null], label: ''}
  const text = '{"looks":"structured"}'
  let requests = 0
  const catalog = models([new OpenRouterComponent(), new AnthropicComponent()], {openrouter: 'fixture-key'}, async (_url, init) => {
    requests++
    const body = JSON.parse(String(init!.body))
    assert.equal(body.messages.find((m: {role: string}) => m.role === 'user').content, JSON.stringify(value))
    return Response.json({choices: [{finish_reason: 'stop', message: {role: 'assistant', content: text}}]})
  })
  const routines = composeRoutines([
    parseRoutine('---\nname: A\ndescription: Pass typed data\nlanguage: javascript\nnext: B\n---\nexport default input => input;'),
    parseRoutine('---\nname: B\ndescription: Read typed data\nmodel: {provider: openrouter, id: anthropic/claude-haiku-4.5}\n---\nRead the input.'),
  ], catalog, [], ['B', 'openrouter-haiku'], new Map(), false, new Map(), evaluator).routines
  const {control} = await setup([...catalog.bindings, ...routines.map(r => r.binding)])
  t.after(() => control.close())
  const id = await control.start('A', value, routines.find(r => r.binding.id === 'A')!.permissions, limits)
  assert.deepEqual(await control.run(id), {status: 'completed', content: text})
  assert.deepEqual(await control.value(control.view(id).position!.input!), value)
  assert.equal(requests, 1)
})

test('code uses the same transfer and inherited completion contract as model routines',async t=>{
  let release!:(value:{isError:boolean;content:string})=>void
  const slow=tool(()=>new Promise(resolve=>{release=resolve}),'slow')
  const source=(name:string,header:string,body:string)=>parseRoutine(`---\nname: ${name}\ndescription: Code flow\nlanguage: javascript\n${header}\n---\n${body}`)
  const routines=composeRoutines([
    source('A','tools: [slow: async]\nnext: G','export default async (input,t,c) => {const work=t.slow(input); await c.receipt(work); return "foreground";}'),
    source('G','','export default async (input,t,c) => (await c.receive()).content.outcome.content'),
  ],new ModelCatalog([]),[slow],['slow','G'],new Map(),false,new Map(),evaluator).routines
  const {control}=await setup([slow,...routines.map(r=>r.binding)]);t.after(()=>control.close())
  const id=await control.start('A','work',routines.find(r=>r.binding.id==='A')!.permissions,{...limits,steps:60})
  for(let i=0;i<100&&control.view(id).position?.target.id!=='G';i++){await control.pump();await flush()}
  assert.equal(control.view(id).position?.target.id,'G')
  await control.pump();await flush()
  release({isError:false,content:'DONE'})
  assert.deepEqual(await control.run(id),{status:'completed',content:'DONE'})
})

test('a connection with limits gives each child invocation its own allowance; a malformed option is refused at parse',async t=>{
  const echo=tool(async()=>({isError:false,content:'ok'}),'echo')
  const source=(name:string,header:string,body:string)=>parseRoutine(`---\nname: ${name}\ndescription: Code flow\nlanguage: javascript\n${header}\n---\n${body}`)
  // The child spends two calls of its own allowance of four; the parent's allowance of five pays one call per child.
  const routines=composeRoutines([
    source('parent','tools:\n  - worker:\n      limits:\n        calls: 4\n        steps: 8\n        concurrency: 1\n        timeout: 5000','export default async (input,t) => [await t.worker(input), await t.worker(input)]'),
    source('worker','tools: [echo]','export default async (input,t) => { await t.echo(input); await t.echo(input); return input }'),
  ],new ModelCatalog([]),[echo],['echo','worker'],new Map(),false,new Map(),evaluator).routines
  const {control}=await setup([echo,...routines.map(r=>r.binding)]);t.after(()=>control.close())
  const id=await control.start('parent','x',routines.find(r=>r.binding.id==='parent')!.permissions,{...limits,calls:5})
  assert.deepEqual(await control.run(id),{status:'completed',content:['x','x']})
  const children=control.view(id).calls.map(call=>control.view(call.childId!))
  assert.equal(children.length,2)
  for(const child of children){assert.equal(child.allowance,child.id);assert.equal(child.limits.calls,4);assert.equal(child.calls.length,2)}
  assert.throws(()=>source('bad','tools:\n  - worker:\n      limits:\n        calls: 4','export default () => 1'),/Tool connection option/)
  assert.throws(()=>source('bad','tools:\n  - worker:\n      limits:\n        calls: -1\n        steps: 8\n        concurrency: 1\n        timeout: 5000','export default () => 1'),/Tool connection option/)
})
