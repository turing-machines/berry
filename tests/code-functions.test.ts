import {Memory, reference} from '../machine/memory/memory.ts'
import {after, beforeEach, test} from 'node:test'
import assert from 'node:assert/strict'
import {compose} from '../composition/compose.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {evaluator} from '../adapters/code/evaluate.ts'
import {buildComposition, readComposition} from '../native/build.ts'
import {importBundle} from '../machine/memory/bundle.ts'
import {compositionLoader} from '../composition/native.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {parseSource} from '../native/parse.ts'
import {address, type Json} from '../machine/memory/value.ts'
import {outcomeReference, type Outcome, type Call} from '../machine/control/call.ts'
import type {StepInput, Binding} from '../machine/control/step.ts'
import {tool} from './helpers.ts'

const runtime = new JavaScript()
after(() => runtime.close())
let retained = new Memory()
beforeEach(() => {retained = new Memory()})
const held = (outcome: Outcome) => {retained.put(outcome); return outcomeReference(outcome)}
const result = (call: Call) => ({id: call.id, outcome: retained.get(call.outcome!.value.$ref) as Outcome})
const base: StepInput = {memory: {get: async ref => retained.get(ref), put: value => reference(retained.put(value))},state:null,input:'hello',calls:[],results:[],messages:[],budget:{calls:30,steps:30,time_ms:30000}}
const budget = () => ({calls:30,steps:30,concurrency:4,deadline:Date.now()+30000})
const source = (body: string, tools: string[] = [], schema = 'input: {}\noutput: {}') => ({path:'main.md',content:
  `---\nname: main\ndescription: Ordinary function.\nlanguage: javascript\n${schema}\ntools: ${JSON.stringify(tools)}\n---\n${body}`})
const binding = (name: string, execute: (args: unknown) => Promise<{isError:boolean;content:Json}>): Binding => ({
  id:name,version:'1',tool:{definition:{name,description:name,input:{},output:{}},execute},
})
async function machine(bindings: Binding[] = [], store = new MemoryStore()) {
  return compose(store,bindings,4,{load:compositionLoader(new ModelCatalog([]),bindings.map(b=>b.id),runtime)})
}
const call = (id: string, content: Json, args: Json = 'hello'): Call => ({id,args:address(args),target:{id:'save',version:'1',kind:'tool',definition:{name:'save',description:'save'}},childId:null,dispatched:true,
  outcome:held({status:'completed',content})})

test('ordinary functions receive the argument directly and return checked JSON, synchronously or asynchronously', async () => {
  for (const body of ['export default value => value', 'export default async value => await Promise.resolve(value)']) {
    assert.doesNotThrow(()=>parseSource(source(body).content))
    const value = JSON.parse('{"__proto__":{"ordinary":"data"},"nested":[1,true,null]}')
    const step = await runtime.compile(body)({...base,input:value})
    assert.deepEqual(step.result,{status:'completed',content:value})
    assert.deepEqual(step.calls,[])
  }
  for (const value of ['undefined','NaN','1n','({get x(){return 1}})','new Map()'])
    await assert.rejects(Promise.resolve(runtime.compile('export default () => '+value)(base)),/JSON/)
  await assert.rejects(Promise.resolve(runtime.compile('export default async () => new Promise(()=>{})')(base)),/no machine call/)
  await assert.rejects(Promise.resolve(runtime.compile('export default async () => {for(;;) await Promise.resolve()}')(base)),/microtask|interrupted/)
})

test('tool awaits replay retained results in completion order and do not repeat accepted effects', async () => {
  const code = `export default async (input, tools) => {
    const winner = await Promise.race([tools.left(input), tools.right(input)]);
    return tools.save(winner);
  }`
  const execute = evaluator.compile(code,{tools:['left','right','save']})
  const first = (await execute(base))
  assert.deepEqual(first.calls,[{target:'left',args:'hello'},{target:'right',args:'hello'}])
  const right = call('right','R'), left = {...call('left','L'),outcome:null}
  const second = (await execute({...base,state:first.state,calls:[left,right],results:[result(right)]}))
  assert.deepEqual(second.calls,[{target:'save',args:'R'}])
  const saved = call('saved','saved R','R'), doneLeft = call('left','L')
  const third = (await execute({...base,state:second.state,calls:[doneLeft,right,saved],results:[
    result(saved),result(doneLeft),
  ]}))
  assert.deepEqual(third.result,{status:'completed',content:'saved R'})
  assert.deepEqual(third.calls,[])
  const modified = evaluator.compile(code.replace('tools.left(input)','tools.left("changed")'),{tools:['left','right','save']})
  await assert.rejects(async ()=>(await modified({...base,state:first.state,calls:[left,right],results:[result(right)]})),/replay/)
})

test('retained replay operands stay private while authored inputs, results and catalog copies remain mutable', async () => {
  const execute = evaluator.compile(`export default async (input, tools, context) => {
    input.nested.value = "requested";
    const catalog = context.catalog();
    catalog[0].description = "edited copy";
    const pending = tools.save(input);
    input.nested.value = "published";
    context.emit(input);
    input.nested.value = "after publication";
    const result = await pending;
    result.items.push("authored change");
    return {input, result, catalog: context.catalog()[0].description};
  }`, {tools:['save'],catalog:[{name:'save',description:'original'}],
    port:{input:false,output:true}})
  const argument = JSON.parse('{"nested":{"value":"original"},"__proto__":{"ordinary":"data"}}')
  const first = (await execute({...base,input:argument}))
  assert.deepEqual(first.calls,[{target:'save',args:{...argument,nested:{value:'requested'}}}])
  assert.deepEqual(first.updates,[{kind:'message',content:{...argument,nested:{value:'published'}}}])
  const outcome = {items:['retained result']}, accepted = call('saved',outcome,first.calls[0]!.args!)
  const input = {...base,input:argument,state:first.state,calls:[accepted],results:[result(accepted)]}
  const next = (await execute(input))
  assert.deepEqual(next.calls,[])
  assert.deepEqual(next.updates,[])
  assert.deepEqual(next.result,{status:'completed',content:{input:{...argument,nested:{value:'after publication'}},
    result:{items:['retained result','authored change']},catalog:'original'}})
  assert.deepEqual((await execute(input)),next,'The same retained facts produce the same proposal without another effect')
  assert.equal(argument.nested.value,'original')
  assert.deepEqual(outcome,{items:['retained result']})
})

test('undeclared code capabilities fail with the exact missing tool and declared interface', async () => {
  for (const execute of [evaluator, runtime]) {
    const step = execute.compile("export default async (_, tools) => tools[\"machine.state.read\"]({key:\"note\"})", {tools:['known']})
    await assert.rejects(async () => step(base), /Tool "machine\.state\.read" is not declared.*Available tools: \["known"\]/)
    const inspect = execute.compile("export default (_, tools) => ({present: \"machine.state.read\" in tools, keys: Object.keys(tools)})", {tools:['known']})
    assert.deepEqual((await inspect(base)).result, {status:'completed',content:{present:false,keys:['known']}})
  }
})

test('caught failures are ordinary errors; uncaught dependency outcomes survive without auto-retry or lost siblings', async () => {
  const bindings = [binding('bad',async()=>({isError:true,content:'Rejected purchase'})),binding('good',async()=>({isError:false,content:'ok'}))]
  const m=await machine(bindings)
  try {
    for(const [body,expected] of [
      ['export default async (_,t)=>{await Promise.all([t.bad(null),t.good(null)]);return "bad"}',{status:'failed',content:'Rejected purchase'}],
      ['export default async (_,t)=>{try {await t.bad(null)} catch(error) {return error.outcome.content}}',{status:'completed',content:'Rejected purchase'}],
      ['export default async (_,t)=>{try {await t.bad(null)} catch(error) {error.outcome.status="completed";throw error}}',{status:'failed',content:'Rejected purchase'}],
    ] as const) {
      const root=await m.prepare(buildComposition([source(body,['bad','good'])],'main',[],['bad','good']),['bad','good'])
      const id=await m.invoke(root,'main',null,budget())
      assert.deepEqual(await m.run(id),expected)
      assert.equal(m.inspect(id).calls.filter(c=>c.target?.definition.name==='bad').length,1)
    }
  }finally{await m.close()}
})

test('recorded awaited work survives machine reopen without repeating a completed effect', async () => {
  let effects=0
  const bindings=[tool(async args=>{effects++;return {isError:false,content:args as Json}},'echo')]
  const store=new MemoryStore(), first=await machine(bindings,store)
  const bundle=buildComposition([source('export default async (x,t)=>{const a=await t.echo(x);return t.echo(a+"!")}', ['echo'])],'main',[],['echo'])
  const root=await first.prepare(bundle,['echo']), id=await first.invoke(root,'main','hello',budget())
  let records:string[]=[]
  try {
    const ready=Promise.withResolvers<void>()
    const unwatch=first.watch(()=>{if(first.inspect(id).calls[0]?.outcome) ready.resolve()})
    const running=first.run(id).catch(()=>null)
    await ready.promise
    unwatch()
    for await(const record of store.read()) records.push(record)
    await first.close()
    await running
    assert.equal(first.inspect(id).calls.length,1)
    assert.equal(effects,1)
  }finally{await first.close()}
  const second=await machine(bindings,new MemoryStore(records))
  try {
    assert.deepEqual(await second.run(id),{status:'completed',content:'hello!'})
    assert.equal(effects,2,'first call was read from History, only the next effect was dispatched')
  }finally{await second.close()}
})

test('captured ESM dependencies travel in the bundle and scoped routine calls retain their grants', async () => {
  const sources=[source(`import {total} from './lib/prices.js'; import {suffix} from 'format.js';
export default async (input, tools) => tools.echo(total(input)+suffix);`,['echo']),
    {path:'lib/prices.js',content:`import {multiply} from './multiply.mjs'; export const total = xs => xs.reduce((n,x)=>n+multiply(x.price,x.quantity),0);`},
    {path:'lib/multiply.mjs',content:'export const multiply = (a,b) => a*b;'},
    {path:'format.js',content:'export const suffix = " USD";'},
    {path:'unused.js',content:'throw new Error("Not part of the closure")'},
  ]
  const bundle=buildComposition(sources,'main',[],['echo'])
  const imported=importBundle(bundle), composition=readComposition(ref=>imported.memory.get(ref),imported.root)
  const code=composition.routines[0]!
  assert.ok('code' in code)
  assert.deepEqual(Object.keys(code.modules!).sort(),['format.js','lib/multiply.mjs','lib/prices.js'])
  const m=await machine([binding('echo',async args=>({isError:false,content:args as Json}))])
  try {
    const root=await m.prepare(bundle,['echo'])
    const id=await m.invoke(root,'main',[{price:2,quantity:3},{price:5,quantity:1}],budget())
    assert.deepEqual(await m.run(id),{status:'completed',content:'11 USD'})
    await assert.rejects(m.prepare(bundle,[]),/grant/)
  }finally{await m.close()}
  assert.throws(()=>buildComposition(sources.filter(s=>s.path!=='lib/multiply.mjs'),'main',[],['echo']),/not supplied/)
  for(const module of ['node:fs','https://example.com/lib.js','../../outside.js']) {
    assert.throws(()=>buildComposition([source(`import x from ${JSON.stringify(module)};export default ()=>x`)],'main'),/Invalid|escapes|not supplied/)
  }
  assert.throws(()=>buildComposition([source('export default async ()=>import("node:fs")')],'main'),/Dynamic import/)
})

test('ordinary functions cannot bypass schemas or invoke undeclared machine tools', async () => {
  let effects=0
  const m=await machine([binding('secret',async()=>{effects++;return {isError:false,content:'secret'}})])
  try {
    const root=await m.prepare(buildComposition([source('export default async (x,t)=>t.secret(x)')],'main'),[])
    const id=await m.invoke(root,'main','hello',budget())
    assert.equal((await m.run(id)).status,'failed');assert.equal(effects,0)
    const invalid=await m.prepare(buildComposition([source('export default x=>x',[],'input: {type: string}\noutput: {type: number}')],'main'),[])
    await assert.rejects(m.invoke(invalid,'main',42,budget()))
    const bad=await m.invoke(invalid,'main','wrong type',budget())
    assert.equal((await m.run(bad)).status,'failed')
  }finally{await m.close()}
})

test('a real installed ESM library can be captured without host module access at execution', async () => {
  const {readFileSync} = await import('node:fs')
  const library = readFileSync(new URL('../node_modules/acorn/dist/acorn.mjs', import.meta.url), 'utf8')
  const bundle = buildComposition([
    source('import {parse} from "acorn.mjs"; export default text => parse(text,{ecmaVersion:2023}).body.length'),
    {path:'acorn.mjs',content:library},
  ],'main')
  const m=await machine()
  try {
    const root=await m.prepare(bundle,[])
    const id=await m.invoke(root,'main','const x=1; const y=2;',budget())
    assert.deepEqual(await m.run(id),{status:'completed',content:2})
  }finally{await m.close()}
})

test('unknown effects after reopen are retained as unknown, never automatically retried', async () => {
  let effects=0
  const release=Promise.withResolvers<void>(), dispatched=Promise.withResolvers<void>()
  const bindings=[binding('effect',async()=>{effects++;dispatched.resolve();await release.promise;return {isError:false,content:'late'}})]
  const store=new MemoryStore(), first=await machine(bindings,store)
  const root=await first.prepare(buildComposition([source('export default async (input,tools)=>tools.effect(input)',['effect'])],'main',[],['effect']),['effect'])
  const id=await first.invoke(root,'main','original',budget())
  const running=first.run(id).catch(()=>null)
  await dispatched.promise
  const records=await Array.fromAsync(store.read())
  await first.close();release.resolve();await running
  const second=await machine(bindings,new MemoryStore(records))
  try {
    assert.equal((await second.run(id)).status,'unknown')
    assert.equal(effects,1)
  }finally{await second.close()}
})

test('ordinary modules can call scoped native functions without exposing undeclared siblings', async () => {
  const parent=source('export default async (input,tools)=>tools.child(input)',['child'])
  parent.content=parent.content.replace('name: main','name: suite.main')
  const child=source('export default input=>input+"!"')
  child.path='child.md';child.content=child.content.replace('name: main','name: suite.child')
  const m=await machine()
  try {
    const root=await m.prepare(buildComposition([parent,child],'suite.main'),[])
    const id=await m.invoke(root,'suite.main','scoped',budget())
    assert.deepEqual(await m.run(id),{status:'completed',content:'scoped!'})
    assert.ok(m.inspect(id).calls[0]?.childId)
  }finally{await m.close()}
})

test('omitted schemas preserve JSON values and entry may live in a captured module', async () => {
  const header=source('export {default} from "./entry.mjs"',[],'')
  const bundle=buildComposition([header,{path:'entry.mjs',content:'export default value => value ?? "no input"'}],'main')
  const m=await machine()
  try {
    const root=await m.prepare(bundle,[])
    const empty=await m.invoke(root,'main',undefined,budget())
    assert.deepEqual(await m.run(empty),{status:'completed',content:'no input'})
    for (const value of [{nested:[1,true,null]}, [], 42, false, '']) {
      const id=await m.invoke(root,'main',value,budget())
      assert.deepEqual(await m.run(id),{status:'completed',content:value})
    }
  }finally{await m.close()}
  assert.doesNotThrow(()=>parseSource(source('export default x=>x',[],'port: {input: true, output: true, limits: {messages: 8, bytes: 1000, pending: 1}}').content))
  assert.throws(()=>parseSource(source('export function step(){}').content),/export a default function/)
})

test('replay state fingerprints large arguments instead of copying payloads into another state owner', async () => {
  const input='x'.repeat(1024*1024)
  const first=(await evaluator.compile('export default (x,t)=>t.save(x)',{tools:['save']})({...base,input}))
  assert.deepEqual(first.calls,[{target:'save',args:input}])
  assert.ok(JSON.stringify(first.state).length<200)
})

test('code positions retain inherited completion semantics without transporting prior payloads', async () => {
  const history = [call('earlier', 'x'.repeat(5 * 1024 * 1024))]
  for (const engine of [evaluator, runtime]) {
    const complete = engine.compile('export default input => input')
    assert.deepEqual((await complete({...base, background: history})).result, {status: 'completed', content: 'hello'})
    const pending = {...history[0]!, outcome: null}
    assert.equal((await complete({...base, background: [pending]})).result, undefined,
      'A terminal position still waits for inherited work')
    const receive = engine.compile('export default async (_, tools, context) => (await context.receive()).content')
    const waiting = await receive({...base, background: [pending]})
    const notification = {id: 'earlier', outcome: {status: 'completed' as const, content: {exact: 'retained result'}}}
    const received = await receive({...base, state: waiting.state, background: history, notifications: [notification]})
    assert.deepEqual(received.result, {status: 'completed', content: {type: 'call.completed', outcome: notification.outcome}})
    assert.deepEqual(received.consume, ['earlier'])
    assert.deepEqual((await receive({...base, state: received.state, background: history})).result, received.result,
      'The original notification remains replayable after consumption')
    await assert.rejects(async () => complete({...base, input: 'x'.repeat(5 * 1024 * 1024)}), /input limit/,
      'The current business input is never truncated or exempted from its allowance')
  }
})

test('a delivered result crosses the code boundary once while preserving its exact value', async () => {
  const content = 'Exact result. '.repeat(180_000)
  for (const engine of [evaluator, runtime]) {
    const execute = engine.compile('export default async (input, tools) => (await tools.save(input)).length', {tools: ['save']})
    const first = await execute(base), completed = call('large-result', content)
    const final = await execute({...base, state: first.state, calls: [completed], results: [result(completed)]})
    assert.deepEqual(final.result, {status: 'completed', content: content.length})
    assert.deepEqual(final.calls, [])
  }
})

test('ports replay received messages and publications once, interleaved with tool completion', async () => {
  const execute = evaluator.compile(`export default async (_, tools, context) => {
    const first = await context.receive();
    context.emit(first.content, 'progress');
    const pending = tools.save(first.content);
    const saved = await pending;
    const receipt = await context.receipt(pending);
    const second = await context.receive();
    context.emit({saved, next: second.content, receipt});
    return second.content;
  }`, {tools:['save'], port:{input:true,output:true}})
  const waiting = (await execute(base))
  assert.equal(waiting.wait, true)
  const first = (await execute({...base,state:waiting.state,messages:[{id:'one',content:'A'},{id:'two',content:'B'}]}))
  assert.deepEqual(first.consumeMessages,['one'])
  assert.deepEqual(first.updates,[{kind:'progress',content:'A'}])
  assert.deepEqual(first.calls,[{target:'save',args:'A'}])
  const completed={...call('saved','stored','A'),childId:'child'}
  const second=(await execute({...base,state:first.state,calls:[completed],results:[result(completed)],messages:[{id:'two',content:'B'}]}))
  assert.deepEqual(second.consumeMessages,['two'])
  assert.deepEqual(second.updates,[{kind:'message',content:{saved:'stored',next:'B',receipt:{callId:'saved',executionId:'child'}}}])
  assert.deepEqual(second.result,{status:'completed',content:'B'})
  assert.deepEqual(second.calls,[])
  const reopened=(await execute({...base,state:second.state,calls:[completed]}))
  assert.deepEqual(reopened.updates,[])
  assert.deepEqual(reopened.result,second.result)
  assert.deepEqual(reopened.consumeMessages,[])
  const changed=evaluator.compile('export default async (_,t,c)=>{const m=await c.receive();c.emit("changed","progress");return t.save(m.content)}',
    {tools:['save'],port:{input:true,output:true}})
  await assert.rejects(async ()=>(await changed({...base,state:first.state,calls:[completed],results:[result(completed)]})),/replay/)
  for(const code of ['export default (_,t,c)=>c.receive()', 'export default (_,t,c)=>{c.emit("secret");return null}'])
    await assert.rejects(async ()=>(await evaluator.compile(code)(base)),/no .* port/)
})

test('a call receipt arrives before completion and replay does not repeat publication or the call', async () => {
  const code = `export default async (_,t,c) => {
    const work=t.save(null);
    const receipt=await c.receipt(work);
    c.emit(receipt);
    return await work;
  }`
  const execute=evaluator.compile(code,{tools:['save'],port:{input:false,output:true}})
  const first=(await execute(base)), open={...call('saved','OK',null),childId:'child',outcome:null}
  assert.equal(first.again,true)
  const admitted=(await execute({...base,state:first.state,calls:[open]}))
  assert.deepEqual(admitted.updates,[{kind:'message',content:{callId:'saved',executionId:'child'}}])
  assert.equal(admitted.result,undefined)
  assert.deepEqual(admitted.calls,[])
  const completed={...open,outcome:held({status:'completed' as const,content:'OK'})}
  const done=(await execute({...base,state:admitted.state,calls:[completed],results:[result(completed)]}))
  assert.deepEqual(done.result,{status:'completed',content:'OK'})
  assert.deepEqual(done.updates,[])
})

test('rejected call admission never produces an acceptance receipt, even when the target exists', async () => {
  const execute=evaluator.compile(`export default async (_,t,c)=>{
    const work=t.save(null);
    work.catch(()=>{});
    try {return await c.receipt(work)} catch(error) {return error.message}
  }`,{tools:['save']})
  const first=(await execute(base))
  const rejected={...call('rejected','unused',null),dispatched:false,rejected:true as const,
    outcome:held({status:'failed' as const,content:'Input does not satisfy the schema'})}
  const done=(await execute({...base,state:first.state,calls:[rejected],results:[result(rejected)]}))
  assert.deepEqual(done.result,{status:'completed',content:'A rejected call has no acceptance receipt'})
})
