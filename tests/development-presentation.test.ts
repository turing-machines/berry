import {toolNames} from '../routines/links.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {JavaScript} from '../adapters/code/javascript.ts'
import {parseSource} from '../routines/parse.ts'
import {setup,limits} from './helpers.ts'
import type {Json} from '../machine/memory/value.ts'

const source=parseSource(readFileSync('bundles/development/request.md','utf8'))
test('development presents only accepted reports and preserves accepted artifacts on a known display refusal',async t=>{
  assert.ok('code' in source)
  const runtime=new JavaScript();t.after(()=>runtime.close())
  for(const mode of ['accepted','unmet','refused','text'] as const) {
    const ref={surface:'surface:'+'a'.repeat(64),revision:1},seen:unknown[]=[]
    const result={done:mode!=='unmet',problems:[],attempts:1,report:{summary:'Retained work',installations:['root'],tests:['test'],
      ...(mode==='text'?{}:{surfaces:[ref]})}}
    const tool=(id:string,execute:(input:unknown)=>Promise<{isError:boolean;content:Json}>)=>({id,version:'test',tool:{definition:{name:id,description:id,input:{},output:{}},execute}})
    const {control}=await setup([{id:'request',version:runtime.version,definition:source.definition,port:source.port!,
      step:runtime.compile(source.code,{tools:toolNames(source),port:source.port!})},
      tool('get_context',async()=>({isError:false,content:{input:'Make a form',turns:[],pending:{id:'boundary'},messages:[],callId:'request-call',
        calls:[{id:'boundary',childId:null,target:{id:'model'}},{id:'request-call',childId:'child',target:{id:'request'}}]}})),
      tool('developer_work',async()=>({isError:false,content:result})),
      tool('present_ui',async input=>{seen.push(input);return mode==='refused'?{isError:true,content:{error:'Unavailable current publication'}}:{isError:false,content:{shown:true}}}),
    ])
    try {
      const id=await control.start('request',{},toolNames(source),{...limits,calls:8,steps:24})
      const outcome=await control.run(id)
      assert.equal(outcome.status,'completed',JSON.stringify(outcome))
      assert.deepEqual(outcome.content,mode==='refused'?{...result,presentationError:{error:'Unavailable current publication'}}:result)
      assert.deepEqual(seen,['accepted','refused'].includes(mode)?[{presentation:[ref]}]:[])
      assert.equal(control.view(id).calls.filter(c=>c.target?.definition.name==='developer_work').length,1)
    }finally{await control.close()}
  }
})
