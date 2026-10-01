import {test} from 'node:test'
import assert from 'node:assert/strict'
import {composeRoutines} from '../composition/native.ts'
import { parseRoutine } from '../native/parse.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {evaluator} from '../adapters/code/evaluate.ts'
import {setup,limits,flush,tool} from './helpers.ts'
import {readFileSync} from 'node:fs'
import {models} from '../composition/models.ts'

test('a schema-free code result reaches generation as exact input; textual JSON stays text on return', async t => {
  const value = {items: [1, false, null], label: ''}
  const text = '{"looks":"structured"}'
  let requests = 0
  const catalog = models(readFileSync('assemblies/models.yaml', 'utf8'), {openrouter: 'fixture-key'}, async (_url, init) => {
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
