import {test, type TestContext} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp, mkdir, readFile, writeFile, rm, rename} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {discoverRuntimes, inspectRuntime} from '../adapters/discovery/executables.ts'
import {readACPConfiguration, acpTimeout, type ACPSessionCapabilities, type ACPConfiguration} from '../components/acp/configuration.ts'
import {ACPResource} from '../components/acp/resource.ts'
import {LocalComputerResource} from '../components/computer/resource.ts'
import type {ComponentState} from '../components/contracts.ts'
import {Workspace} from '../adapters/workspace/workspace.ts'
import {SystemClock} from '../adapters/clock/system.ts'
import {History} from '../machine/history/history.ts'
import {State} from '../machine/history/state.ts'
import {MemoryStore} from '../adapters/stores/memory.ts'
import {address, type Json} from '../machine/memory/value.ts'
import type {Message, Port, Update} from '../machine/ports/port.ts'
import {compose} from '../composition/compose.ts'
import {compositionLoader} from '../composition/native.ts'
import {Communication} from '../composition/communication.ts'
import {UIHost} from '../composition/ui-host.ts'
import {sessionTools} from '../composition/session.ts'
import {machineTool} from '../composition/machine-description.ts'
import {JavaScript} from '../adapters/code/javascript.ts'
import {Agents} from '../machine/agents.ts'
import {ModelCatalog} from '../machine/models/catalog.ts'
import {buildComposition} from '../native/build.ts'
import {packageBundle} from '../machine/package.ts'
import type {SurfaceReference} from '../machine/ui/content.ts'
import type {ToolResult} from '../machine/control/tool.ts'
import {errorDiagnostic} from '../utils/error.ts'
import {readActivityReport} from '../machine/ports/report.ts'
import type {ConversationSettings} from '../machine/ports/settings.ts'
import {readACPSessionOperation, acpSessionPrompt, acpSessionSettings} from '../components/acp/session.ts'
import {ClaudeCodeProfile, type HarnessProfile} from '../components/acp/profiles.ts'
import type {ACPSessionConfiguration} from '../components/acp/session.ts'
import {tool as testTool} from './helpers.ts'
import {retainFile, readFile as readRetainedFile, fileBytes} from '../machine/files.ts'
import {readContent} from '../machine/ports/content.ts'
import {acpMessageContent} from '../components/acp/presentation.ts'

const clock = new SystemClock(), linux = {skip: process.platform !== 'linux'}
const environment = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP'].flatMap(name => process.env[name] ? [[name, process.env[name]!]] : []))

// An interrupted turn leaves the native session usable: the next use restores
// the agent's own record and sends only its new prompt.
async function continued(operation: Promise<ToolResult>) {
  const result = await operation
  assert.equal(result.isError, false, JSON.stringify(result.content))
  return result
}

async function refused(operation: Promise<ToolResult>) {
  const result = await operation
  assert.equal(result.isError, true)
  assert.equal((result.content as {error: {type: string}}).error.type, 'acp_continuation_refused')
}

async function fixture(t: TestContext, session: ACPSessionCapabilities = {interaction: false, authentication: false, workspace: false, tools: false, attachments: false}) {
  const root = await mkdtemp(join(tmpdir(), 'berry-acp-')), home = join(root, 'home'), directory = join(root, 'workspace'), bin = join(root, 'bin')
  await Promise.all([mkdir(home), mkdir(directory), mkdir(bin)])
  const command = join(bin, 'controlled-acp')
  await writeFile(command, '#!' + process.execPath + '\n' + await readFile(new URL('./fixtures/acp-peer.mjs', import.meta.url), 'utf8'), {mode: 0o700})
  const scope = {platform: process.platform, paths: [bin], workspace: directory}, signal = new AbortController().signal
  const profiles = [{id: 'controlled', title: 'Independent ACP peer', commands: {[process.platform]: ['controlled-acp']}, args: []}]
  const discovered = await discoverRuntimes(profiles, scope, signal)
  const runtime = await inspectRuntime(discovered.candidates[0]!, scope, profiles, signal)
  const configuration = readACPConfiguration({runtime, cwd: directory, home, seconds: 15, session})
  const workspace = new Workspace(directory), store = new MemoryStore(), history = await History.open(store, () => 'acp-controlled'), state = new State(history)
  const computer = new LocalComputerResource('computer', {...environment, ACP_TEST_SECRET: 'never-inherit', NODE_OPTIONS: '--no-warnings'}, clock, undefined, undefined, join(root, 'owners'), workspace)
  const resources: ACPResource[] = []
  const open = (owner: ComponentState = state, config: ACPConfiguration = configuration, retain = history.retain.bind(history)) => {const resource = new ACPResource('acp', computer, config, directory, owner, undefined, clock, workspace, retain); resources.push(resource); return resource}
  const resource = open()
  t.after(async () => {for (const item of resources) await item.close(); await computer.close(); await workspace.close(); await history.close(); await rm(root, {recursive: true, force: true})})
  const trace = async () => (await readFile(join(home, 'native.log'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
  const tool = (resource: ACPResource) => {const binding = resource.binding; assert.ok('tool' in binding); return binding.tool}
  return {root, home, configuration, computer, resource, history, state, store, open, tool, trace, directory, command}
}

test('live ACP image, audio and embedded resources use verified ordinary Content without attachment input grants', linux, async t => {
  const f = await fixture(t), binding = f.resource.sessionBinding, signal = AbortSignal.timeout(20000), channel = port(signal)
  assert.ok('tool' in binding)
  const result = await binding.tool.execute({operation:'prompt',content:'media'}, {id:'live-media',signal,port:channel.io})
  assert.equal(result.isError, false)
  const events = channel.events.map(event => event.content).filter(value => (value as {type?:string}).type === 'acp.update') as {
    native: {update: {content: {type: string; data?: string; resource?: {blob?: string}}}}; content?: Json}[]
  const media = events.filter(event => typeof event.content === 'object')
  assert.equal(media.length, 3)
  for (const [index, event] of media.entries()) {
    const part = readContent(event.content)!.parts[0]!
    assert.ok('file' in part)
    const manifest = readRetainedFile(await f.history.value(part.file.$ref))
    const bytes = Buffer.concat(await Array.fromAsync(fileBytes({get: f.history.value.bind(f.history)}, manifest)))
    const native = event.native.update.content
    assert.deepEqual(bytes, Buffer.from(native.data ?? native.resource!.blob!, 'base64'))
    assert.equal(part.bytes, bytes.length)
    assert.equal(part.filename, ['native-image', 'native-audio', 'native-attachment'][index])
  }
  assert.ok(events.some(event => event.content === 'Native document text.'))
  assert.ok(events.some(event => event.content === '[Native resource: External native resource]'))
  assert.equal((await f.trace()).filter(event => event.type === 'prompt').length, 1)
})

test('native media rejects invalid byte encodings and MIME substitutions before client presentation', () => {
  assert.throws(() => acpMessageContent({sessionUpdate:'agent_message_chunk',content:{type:'image',mimeType:'text/html',data:'AQID'}}), /media type/)
  assert.throws(() => acpMessageContent({sessionUpdate:'agent_message_chunk',content:{type:'audio',mimeType:'audio/wav',data:'broken'}}), /base64/)
})

test('file-capable ACP retains a multi-megabyte native report in Content and completes without expanding the Port',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: true, tools: true, attachments: true}),binding=f.open(undefined,{runtime:f.configuration.runtime,cwd:f.directory,home:f.home,session:f.configuration.session,seconds:60}).sessionBinding,
    signal=AbortSignal.timeout(90000),channel=port(signal)
  const own=f.computer.own.bind(f.computer)
  t.mock.method(f.computer,'own',async(...args:Parameters<typeof own>)=>{
    const handle=await own(...args)
    void handle.done.catch(error=>t.diagnostic(JSON.stringify({process:args[0],error:errorDiagnostic(error)})))
    return handle
  })
  assert.ok('tool' in binding)
  const result=await binding.tool.execute({operation:'prompt',content:'large-tool-report',tools:[]},{id:'large-report',signal,port:channel.io})
    .catch(error=>{t.diagnostic(JSON.stringify(errorDiagnostic(error)));throw error})
  assert.equal(result.isError,false)
  assert.equal((result.content as {text:string}).text,'Large native report retained')
  const event=channel.events.map(event=>event.content).find(value=>(value as {original?:unknown}).original) as {original:{$ref:string};native:{update:Record<string,Json>}}
  assert.ok(event)
  assert.equal(event.native.update.status,'completed');assert.equal(event.native.update._meta,undefined);assert.equal(event.native.update.rawOutput,undefined)
  const memory={get:f.history.value.bind(f.history)},manifest=readRetainedFile(await memory.get(event.original.$ref))
  const bytes=Buffer.concat(await Array.fromAsync(fileBytes(memory,manifest)))
  const original=JSON.parse(bytes.toString('utf8'))
  const data=Buffer.alloc(4*1048576,37).toString('base64')
  assert.equal(original.update._meta.document,data);assert.equal(original.update.rawOutput.document,data)
  assert.equal(JSON.stringify(event).length<65536,true)
  assert.equal((await f.trace()).filter(event=>event.type==='prompt').length,1)
})

test('lost native observation retention interrupts the turn and the session continues from its native record without replay',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: true, tools: true, attachments: true}),resource=f.open(undefined,undefined,async()=>{throw new Error('Controlled Content failure')}),binding=resource.sessionBinding
  assert.ok('tool' in binding)
  const signal=AbortSignal.timeout(20000),channel=port(signal)
  await assert.rejects(binding.tool.execute({operation:'prompt',content:'lost-tool-report',tools:[]},{id:'lost-report',signal,port:channel.io}),
    error=>JSON.stringify(errorDiagnostic(error)).includes('native observation retention failed'))
  const next=f.resource.sessionBinding;assert.ok('tool' in next)
  await continued(next.tool.execute({operation:'prompt',session:'lost-report',content:'Continue after loss',tools:[]},
    {id:'after-lost-report',signal,port:port(signal).io}))
  const trace=await f.trace()
  assert.deepEqual(trace.filter(event=>event.type==='prompt').map(event=>event.text),['lost-tool-report','Continue after loss'])
  assert.equal(trace.filter(event=>event.type==='load').length,1)
  assert.equal(((await f.state.get('sessions','lost-report')).value as {interrupted:string}).interrupted,'lost-report')
})

function port(signal: AbortSignal, onEmit?: (value: Json) => void) {
  const events: (Message & Update)[] = [], input: Message[] = []
  let waiting: {resolve(message: Message): void; reject(error: Error): void} | undefined
  signal.addEventListener('abort', () => {waiting?.reject(new Error('Input closed')); waiting = undefined}, {once: true})
  const send = (content: Json) => {const message = {id: 'input-' + events.length, content}; if (waiting) {waiting.resolve(message); waiting = undefined} else input.push(message)}
  const io: Port = {
    emit: async value => {events.push(value); onEmit?.(value.content); return events.length},
    emitBatch: async values => Promise.all(values.map(value => io.emit(value))),
    receive: async () => {signal.throwIfAborted(); assert.equal(waiting, undefined); return input.shift() ?? new Promise<Message>((resolve, reject) => {waiting = {resolve, reject}})},
  }
  return {events, send, io}
}

test('the captured text Tool keeps its complete definition, version law and Port', linux, async t => {
  const f = await fixture(t, {interaction: true, authentication: false, workspace: false, tools: false, attachments: false}), binding = f.resource.binding
  assert.ok('tool' in binding)
  // The definition is the captured contract and states the continuation law;
  // changing it requires a reviewed update of the agents that captured it.
  assert.equal(address(binding.tool.definition), 'sha256:ada07a66ede88a956b376c280262e9e62e60d6dfa40ac86d6309513b3066b5c7')
  assert.equal(binding.version, address({implementation: 'acp-text-v1-sdk-1.7.0', resource: f.resource.identity, computer: f.computer.version}))
  assert.deepEqual(binding.port, {input: true, output: true, limits: {messages: 1024, bytes: 3 * 1048576, pending: 32}})
  assert.notEqual(binding.version, f.resource.sessionBinding.version)
  const session=f.resource.sessionBinding
  assert.ok('tool' in session)
  assert.equal(session.tool.definition.name,'acp.session')
  assert.equal(session.version,address({implementation:'acp-session-v2-sdk-1.7.0-mcp-1.30.1',resource:f.resource.identity,computer:f.computer.version}))
  assert.deepEqual(session.port,{input:true,output:true,limits:{messages:1024,bytes:12*1048576,pending:32}})
  const changed=f.open(undefined,{...f.configuration,session:{...f.configuration.session,authentication:true}}).sessionBinding
  assert.notEqual(session.version,changed.version,'Changing the explicit profile changes the exact binding')
})

test('one native output burst admits its text as merged observations before its terminal response without queue overflow',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: true, tools: true, attachments: false}),binding=f.resource.sessionBinding,signal=new AbortController().signal,channel=port(signal)
  assert.ok('tool' in binding)
  const emit=channel.io.emit
  let active=0,maximum=0
  channel.io.emit=async value=>{
    maximum=Math.max(maximum,++active)
    try {await delay(5);return await emit(value)} finally {active--}
  }
  const result=await binding.tool.execute({operation:'prompt',content:'notification-burst',tools:[]},{id:'burst',signal,port:channel.io})
  const expected=Array.from({length:96},(_,index)=>'chunk-'+index+';')
  assert.equal(result.isError,false);assert.equal((result.content as {text:string}).text,expected.join(''))
  const updates=channel.events.map(event=>event.content as {type:string;phase:string;native?:{update?:{sessionUpdate:string;content?:{text:string}}}})
    .filter(event=>event.native?.update?.sessionUpdate==='agent_message_chunk')
  assert.equal(updates.map(event=>event.native!.update!.content!.text).join(''),expected.join(''))
  assert.ok(updates.length<expected.length,'Transport chunks of one message are one observation, not a record per chunk')
  assert.equal(updates.reduce((total,event)=>total+((event as {chunks?:number}).chunks ?? 1),0),expected.length)
  assert.ok(updates.every(event=>event.phase==='turn'),'A received completion cannot overtake preceding notifications')
  assert.equal(maximum,1)
  assert.equal((await f.trace()).filter(event=>event.type==='prompt').length,1)
})

test('a long native stream continues past the former event cap as merged observations',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: false, tools: false, attachments: false}),binding=f.resource.sessionBinding,signal=new AbortController().signal,channel=port(signal)
  assert.ok('tool' in binding)
  const result=await binding.tool.execute({operation:'prompt',content:'stream-many'},{id:'long-stream',signal,port:channel.io})
  assert.equal(result.isError,false)
  const expected=Array.from({length:3000},(_,index)=>'t'+index+' ').join('')
  assert.equal((result.content as {text:string}).text,expected)
  const text=channel.events.flatMap(event=>{
    const value=event.content as {type?:string;native?:{update?:{sessionUpdate:string;content?:{text?:string}}}}
    return value.type==='acp.update' && value.native?.update?.sessionUpdate==='agent_message_chunk' ? [value.native.update.content!.text!] : []
  })
  assert.equal(text.join(''),expected)
  assert.ok(channel.events.length<64,'Transport chunks become a few durable observations: '+channel.events.length)
})

test('concurrent native permission requests wait in order instead of failing the turn',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: false, tools: false, attachments: false}),binding=f.resource.sessionBinding,signal=new AbortController().signal
  const channel:ReturnType<typeof port>=port(signal,content=>{
    const event=content as {type?:string;request?:string}
    if(event.type==='acp.permission')channel.send({type:'acp.permission',request:event.request!,option:event.request==='permission-1' ? 'yes' : 'no'})
  })
  assert.ok('tool' in binding)
  const result=await binding.tool.execute({operation:'prompt',content:'permission-pair'},{id:'pair',signal,port:channel.io})
  assert.equal(result.isError,false)
  assert.equal((result.content as {text:string}).text,'Pair: first:yes,second:no')
  assert.deepEqual(channel.events.flatMap(event=>(event.content as {type?:string}).type==='acp.permission' ? [(event.content as {request:string}).request] : []),['permission-1','permission-2'])
})

test('an unanswered question expires alone: it is declined and the turn continues',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: false, tools: false, attachments: false}),signal=new AbortController().signal,channel=port(signal)
  const {seconds: _seconds, ...base}=f.configuration
  const binding=f.open(f.state,readACPConfiguration({...base,timeouts:{setup:5,work:5,human:5}})).sessionBinding
  assert.ok('tool' in binding)
  const result=await binding.tool.execute({operation:'prompt',content:'permission'},{id:'unanswered',signal,port:channel.io})
  assert.equal(result.isError,false)
  assert.equal((result.content as {text:string}).text,'Permission: no')
  assert.ok(channel.events.some(event=>{const value=event.content as {type?:string;reason?:string};return value.type==='acp.permission_closed' && value.reason==='expired'}))
  assert.equal((await f.trace()).some(event=>event.type==='cancel'),false)
})

test('recovery after a host restart stops the original process and releases the session for its next use',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: false, tools: false, attachments: false}),signal=new AbortController().signal
  const first=f.resource.sessionBinding;assert.ok('tool' in first)
  const running=first.tool.execute({operation:'prompt',content:'hanging'},{id:'crashed',signal,port:port(signal).io})
  void running.catch(()=>{})
  for(let i=0;i<1000 && !(await f.trace()).some(event=>event.type==='prompt');i++)await delay(10)
  const binding=f.open().sessionBinding;assert.ok('tool' in binding)
  assert.equal(await binding.tool.recover!({operation:'prompt',content:'hanging'},{id:'crashed',signal,port:port(signal).io}),undefined)
  await running.catch(()=>{})
  assert.equal(((await f.state.get('sessions','crashed')).value as {pending:string|null}).pending,null)
  await continued(binding.tool.execute({operation:'prompt',session:'crashed',content:'After restart'},{id:'after-restart',signal,port:port(signal).io}))
  const trace=await f.trace()
  assert.deepEqual(trace.filter(event=>event.type==='prompt').map(event=>event.text),['hanging','After restart'])
  assert.equal(trace.filter(event=>event.type==='load').length,1)
})

test('a stalled notification admission interrupts the original burst; the session continues without replay',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: true, tools: true, attachments: false}),binding=f.resource.sessionBinding,signal=new AbortController().signal,controller=new AbortController(),channel=port(controller.signal)
  assert.ok('tool' in binding)
  const emit=channel.io.emit,gate=Promise.withResolvers<void>()
  channel.io.emit=async value=>{
    const update=(value.content as {native?:{update?:{sessionUpdate?:string}}}).native?.update
    if(update?.sessionUpdate==='agent_message_chunk') {setTimeout(()=>controller.abort(),50);await gate.promise}
    return emit(value)
  }
  await assert.rejects(binding.tool.execute({operation:'prompt',content:'notification-burst',tools:[]},
    {id:'stalled-burst',signal:controller.signal,port:channel.io}),/interrupted/)
  gate.resolve()
  await continued(binding.tool.execute({operation:'prompt',session:'stalled-burst',content:'Continue after stall',tools:[]},
    {id:'after-burst',signal,port:port(signal).io}))
  assert.deepEqual((await f.trace()).filter(event=>event.type==='prompt').map(event=>event.text),['notification-burst','Continue after stall'])
})

test('slow durable admission backpressures a healthy native response without truncating it',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: true, tools: true, attachments: false}),binding=f.resource.sessionBinding,signal=AbortSignal.timeout(12000),channel=port(signal)
  assert.ok('tool' in binding)
  const emit=channel.io.emit
  channel.io.emit=async value=>{
    const update=(value.content as {native?:{update?:{content?:{text?:string}}}}).native?.update
    if(update?.content?.text==='chunk-3;')await delay(2300)
    return emit(value)
  }
  const result=await binding.tool.execute({operation:'prompt',content:'notification-burst',tools:[]},
    {id:'slow-admission',signal,port:channel.io})
  assert.equal(result.isError,false)
  assert.equal((result.content as {text:string}).text,Array.from({length:96},(_,index)=>'chunk-'+index+';').join(''))
  assert.equal((await f.trace()).filter(event=>event.type==='prompt').length,1)
})

test('an opened native conversation reuses one process across confirmed turns and call Port closure',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: true, tools: true, attachments: false}),binding=f.resource.sessionBinding
  assert.ok('tool' in binding)
  let session:string|undefined
  for(const [index,content] of [undefined,'First ping','Second ping'].entries()) {
    const controller=new AbortController(),channel=port(controller.signal)
    const operation=content===undefined ? {operation:'inspect'} : {operation:'prompt',content}
    const outcome=await binding.tool.execute({...operation,...(session ? {session} : {}),tools:[]},
      {id:'warm-'+index,signal:controller.signal,port:channel.io})
    assert.equal(outcome.isError,false)
    session=(outcome.content as {session:string}).session
    controller.abort() // Control closes the completed Tool Port, not its resource.
  }
  const trace=await f.trace()
  assert.equal(trace.filter(event=>event.type==='new').length,1)
  assert.equal(trace.filter(event=>event.type==='load').length,0)
  assert.deepEqual(trace.filter(event=>event.type==='prompt').map(event=>event.text),['First ping','Second ping'])
  assert.equal(new Set(trace.filter(event=>event.type==='prompt').map(event=>event.native)).size,1)
  await f.resource.close()
  const reopened=f.open().sessionBinding
  assert.ok('tool' in reopened)
  const signal=new AbortController().signal
  const result=await reopened.tool.execute({operation:'prompt',session,content:'After host close',tools:[]},
    {id:'warm-reopened',signal,port:port(signal).io})
  assert.equal(result.isError,false)
  const restored=await f.trace()
  assert.equal(restored.filter(event=>event.type==='new').length,1)
  assert.equal(restored.filter(event=>event.type==='load').length,1)
  assert.deepEqual(restored.filter(event=>event.type==='prompt').map(event=>event.text),['First ping','Second ping','After host close'])
})

test('a losing warm-session claimant cannot close or evict the CAS winner connection',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: true, tools: true, attachments: false}),signal=new AbortController().signal
  const both=Promise.withResolvers<void>(),reused=Promise.withResolvers<void>(),release=Promise.withResolvers<void>()
  let racing=false,reads=0
  const owner:ComponentState={
    get:async(collection,key)=>{
      const value=await f.state.get(collection,key)
      if(racing&&collection==='sessions'&&++reads<=2){if(reads===2)both.resolve();await both.promise}
      return value
    },
    set:async(collection,key,version,value,signal)=>{
      if((value as {pending?:string}).pending==='racer-loser')await reused.promise
      return f.state.set(collection,key,version,value,signal)
    },keys:f.state.keys.bind(f.state),
  }
  const binding=f.open(owner).sessionBinding;assert.ok('tool' in binding)
  const opened=await binding.tool.execute({operation:'inspect',tools:[]},{id:'race-opening',signal,port:port(signal).io})
  const session=(opened.content as {session:string}).session,channel=port(signal),emit=channel.io.emit
  channel.io.emit=async value=>{
    if((value.content as {type?:string}).type==='acp.reused'){reused.resolve();await release.promise}
    return emit(value)
  }
  racing=true
  const winner=binding.tool.execute({operation:'prompt',session,tools:[],content:'Winning prompt'},{id:'racer-winner',signal,port:channel.io})
  void winner.catch(()=>{})
  const loser=binding.tool.execute({operation:'prompt',session,tools:[],content:'Never dispatch'},{id:'racer-loser',signal,port:port(signal).io})
  await refused(loser);release.resolve()
  assert.equal((await winner).isError,false)
  const next=port(signal)
  assert.equal((await binding.tool.execute({operation:'prompt',session,tools:[],content:'Next prompt'},
    {id:'after-race',signal,port:next.io})).isError,false)
  assert.ok(next.events.some(event=>(event.content as {type?:string}).type==='acp.reused'))
  const trace=await f.trace()
  assert.equal(trace.filter(event=>event.type==='new').length,1)
  assert.equal(trace.filter(event=>event.type==='load').length,0)
  assert.deepEqual(trace.filter(event=>event.type==='prompt').map(event=>event.text),['Winning prompt','Next prompt'])
})

test('lost release acknowledgment and old Port closure cannot end the next admitted warm use',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: true, tools: true, attachments: false}),first=new AbortController(),signal=new AbortController().signal
  let armed=false,next:Promise<unknown>|undefined
  const owner:ComponentState={get:f.state.get.bind(f.state),keys:f.state.keys.bind(f.state),
    set:async(collection,key,version,value,writeSignal)=>{
      const saved=await f.state.set(collection,key,version,value,writeSignal)
      if(armed&&(value as {pending?:string|null}).pending===null){
        armed=false
        const channel=port(signal),emit=channel.io.emit
        channel.io.emit=async value=>{
          if((value.content as {type?:string}).type==='acp.reused')first.abort()
          return emit(value)
        }
        assert.ok('tool' in binding)
        next=binding.tool.execute({operation:'prompt',session:key,tools:[],content:'Next admitted turn'},
          {id:'release-next',signal,port:channel.io})
        await next
        assert.ok(channel.events.some(event=>(event.content as {type?:string}).type==='acp.reused'))
        throw new Error('Lost release acknowledgment')
      }
      return saved
    }}
  const binding=f.open(owner).sessionBinding;assert.ok('tool' in binding)
  const opened=await binding.tool.execute({operation:'inspect',tools:[]},{id:'release-opening',signal,port:port(signal).io})
  const session=(opened.content as {session:string}).session
  armed=true
  await assert.rejects(binding.tool.execute({operation:'prompt',session,tools:[],content:'Original turn'},
    {id:'release-original',signal:first.signal,port:port(first.signal).io}),/interrupted/)
  assert.ok(next);assert.equal((await next as {isError:boolean}).isError,false)
  assert.equal((await binding.tool.execute({operation:'prompt',session,tools:[],content:'Last turn'},
    {id:'release-last',signal,port:port(signal).io})).isError,false)
  const trace=await f.trace()
  assert.equal(trace.filter(event=>event.type==='new').length,1)
  assert.equal(trace.filter(event=>event.type==='load').length,0)
  assert.deepEqual(trace.filter(event=>event.type==='prompt').map(event=>event.text),['Original turn','Next admitted turn','Last turn'])
})

test('native sign-in uses declared methods and exact pending RPC correlation without replaying a prompt',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: false, tools: false, attachments: false}),binding=f.resource.sessionBinding,signal=new AbortController().signal
  assert.ok('tool' in binding)
  await writeFile(join(f.home,'require-login'),'true')
  const channel=port(signal,event=>{
    const value=event as {type:string;request:string;presentation:{kind:string;title:string}}
    if(value.type==='acp.interaction') channel.send({type:'acp.interaction',request:value.request,answer:{action:'accept',
      ...(value.presentation.kind==='form' ? {values:{method:'native-account'}} : {})}})
  })
  const result=await binding.tool.execute({operation:'prompt',content:'Hello after login'},{id:'login',signal,port:channel.io})
  assert.equal(result.isError,false)
  const trace=await f.trace()
  assert.equal(trace.filter(item=>item.type==='new-auth-required').length,1)
  assert.deepEqual(trace.filter(item=>item.type==='authenticate').map(item=>item.params),[{methodId:'native-account'}])
  assert.equal(trace.filter(item=>item.type==='prompt').length,1)
  assert.equal(trace.find(item=>item.type==='auth-foreign')?.error.code,-32602)
  assert.equal(trace.find(item=>item.type==='auth-stale')?.error.code,-32602)
  assert.equal(channel.events.filter(item=>(item.content as {type:string}).type==='acp.interaction').length,2)
})

test('declining initial native login keeps the account untouched and permits a later explicit attempt',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: false, tools: false, attachments: false}),binding=f.resource.sessionBinding,signal=new AbortController().signal
  assert.ok('tool' in binding)
  await writeFile(join(f.home,'require-login'),'true')
  let session:string|undefined
  for(const action of ['decline','cancel']) {
    const channel=port(signal,event=>{
      const value=event as {type:string;request:string}
      if(value.type==='acp.interaction')channel.send({type:'acp.interaction',request:value.request,answer:{action}})
    })
    const result=(await binding.tool.execute({operation:'inspect',...(session ? {session} : {})},{id:'login-'+action,signal,port:channel.io})).content as {session:string;status:string}
    assert.equal(result.status,'refused');session=result.session
    assert.equal((await f.state.get('sessions',session)).value && ((await f.state.get('sessions',session)).value as {pending:unknown}).pending,null)
  }
  assert.equal((await f.trace()).some(item=>['authenticate','prompt','new'].includes(item.type)),false)
})

test('terminal sign-in reuses the reviewed executable, obtains human input outside the Port and reinitializes before its one prompt',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: false, tools: false, attachments: false}),binding=f.resource.sessionBinding,signal=new AbortController().signal
  assert.ok('tool' in binding)
  await writeFile(join(f.home,'require-login'),'true');await writeFile(join(f.home,'terminal-login'),'true')
  let human:Promise<void>|undefined
  const channel=port(signal,event=>{
    const value=event as {type:string;request:string;presentation:{kind:string;use:string}}
    if(value.type!=='acp.interaction')return
    if(value.presentation.kind==='form') {channel.send({type:'acp.interaction',request:value.request,answer:{action:'accept',values:{method:'native-account'}}});return}
    human=(async()=>{
      const send=(command:Json)=>f.resource.terminalChannel.send({use:value.presentation.use,command},signal)
      const control=await send({operation:'claim',client:'independent-user'}) as {token:string;sequence:number}
      await send({operation:'write',token:control.token,sequence:control.sequence+1,chars:'controlled-authorization\r'})
      const until=Date.now()+5000
      for(;;) {
        const view=await send({operation:'read'}) as {state:string;exitCode:number}
        if(view.state==='exited'){assert.equal(view.exitCode,0);break}
        assert.ok(Date.now()<until,'native login should exit');await delay(20)
      }
      channel.send({type:'acp.interaction',request:value.request,answer:{action:'accept'}})
    })()
    void human.catch(()=>{})
  })
  const outcome=await binding.tool.execute({operation:'prompt',content:'Terminal authenticated'},{id:'terminal-auth',signal,port:channel.io})
    .catch(async error=>{t.diagnostic(JSON.stringify({error:errorDiagnostic(error),trace:await f.trace(),events:channel.events}));throw error})
  await human
  assert.equal(outcome.isError,false)
  const trace=await f.trace()
  assert.deepEqual(trace.filter(item=>item.type==='terminal-login').map(({args,environment,tty})=>({args,environment,tty})),
    [{args:['--native-login'],environment:'declared',tty:true}])
  assert.equal(trace.some(item=>item.type==='authenticate'),false)
  assert.equal(trace.filter(item=>item.type==='initialize').length,2)
  assert.equal(trace.filter(item=>item.type==='prompt').length,1)
  assert.equal(JSON.stringify(channel.events).includes('controlled-authorization'),false)
  await assert.rejects(f.resource.terminalChannel.send({use:'terminal-auth',command:{operation:'read'}},signal),/no longer available/)
})

test('cancelled and prematurely confirmed sign-in terminals stop their original process and leave an explicit later attempt possible',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: false, tools: false, attachments: false}),binding=f.resource.sessionBinding,signal=new AbortController().signal
  assert.ok('tool' in binding)
  await writeFile(join(f.home,'require-login'),'true');await writeFile(join(f.home,'terminal-login'),'true')
  let session:string|undefined
  for(const action of ['cancel','accept']) {
    const channel=port(signal,event=>{
      const value=event as {type:string;request:string;presentation:{kind:string}}
      if(value.type==='acp.interaction')channel.send({type:'acp.interaction',request:value.request,answer:value.presentation.kind==='form'
        ? {action:'accept',values:{method:'native-account'}} : {action}})
    })
    const result=(await binding.tool.execute({operation:'inspect',...(session ? {session} : {})},{id:'terminal-'+action,signal,port:channel.io})
      .catch(error=>{t.diagnostic(JSON.stringify(errorDiagnostic(error)));throw error})).content as {session:string;status:string}
    session=result.session;assert.equal(result.status,'refused')
    const login=await f.computer.attach('terminal-'+action+':login');await login.done
    assert.equal(login.finished,true);assert.equal(login.cleanupFailure,undefined)
    assert.equal(((await f.state.get('sessions',session)).value as {pending:unknown}).pending,null)
  }
  assert.equal((await f.trace()).some(item=>['new','prompt','authenticate'].includes(item.type)),false)
})

test('interactive ACP validates current-session forms and explicit URL consent while retaining original answers',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: false, workspace: false, tools: false, attachments: false}),binding=f.resource.sessionBinding,signal=new AbortController().signal
  assert.ok('tool' in binding)
  let session:string|undefined
  for (const text of ['form','link','form-foreign','form-unsupported']) {
    const channel=port(signal,event=>{
      const value=event as {type:string;request:string;presentation:{kind:string}}
      if(value.type!=='acp.interaction')return
      channel.send({type:'acp.interaction',request:'foreign',answer:{action:'decline'}})
      channel.send({type:'acp.interaction',request:value.request,answer:{action:'accept',values:{count:10}}})
      channel.send({type:'acp.interaction',request:value.request,answer:{action:'accept',...(value.presentation.kind==='form'
        ? {values:{title:'Sample',count:2,enabled:false,tags:['code'],style:'full'}} : {})}})
    })
    const outcome=await binding.tool.execute({operation:'prompt',content:text,...(session ? {session} : {})},{id:'interactive-'+text,signal,port:channel.io})
    const result=outcome.content as {session:string;text:string};session=result.session
    if(text==='form' || text==='link') {
      assert.match(result.text,/Interaction: accept/)
      assert.equal(channel.events.filter(item=>(item.content as {type:string}).type==='acp.input_refused').length,2)
      if(text==='link')assert.equal(channel.events.filter(item=>(item.content as {type:string}).type==='acp.interaction_completed').length,1)
    } else {
      assert.match(result.text,/Interaction: refused/)
      assert.equal(channel.events.some(item=>(item.content as {type:string}).type==='acp.interaction'),false)
    }
  }
  const trace=await f.trace()
  assert.ok(trace.filter(item=>item.type==='initialize').every(item=>item.capabilities.elicitation.form && item.capabilities.elicitation.url))
  assert.deepEqual(trace.find(item=>item.type==='elicitation').result,{action:'accept',content:{title:'Sample',count:2,enabled:false,tags:['code'],style:'full'}})
  assert.deepEqual(trace.filter(item=>item.type==='elicitation' && item.error).map(item=>item.error.code),[-32602,-32602])
  assert.equal(trace.filter(item=>item.type==='prompt').length,4)
})

for(const behavior of ['completed','failed','unknown'])test(`native MCP proposals preserve ${behavior} parent Tool outcomes through actual Control admission`,linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: true, tools: true, attachments: false}),code=new JavaScript(),permissions=['acp.session','echo',"machine.call.read","machine.call.send","machine.call.cancel"]
  const invocations:unknown[]=[]
  const echo=testTool(async(args,call)=>{invocations.push({args,id:call.id});if(behavior==='unknown')throw new Error('Controlled loss after the original effect');return {isError:behavior==='failed',content:{echo:args as Json}}})
  const machine=await compose(new MemoryStore(),machine=>[f.resource.sessionBinding,echo,...new Communication(machine,clock,permissions).bindings],4,
    {clock,load:compositionLoader(new ModelCatalog([]),permissions,code)})
  t.after(async()=>{await machine.close();await code.close()})
  const source=`---
name: bridge
description: Captured Tool return path
language: javascript
catalog: true
tools: [acp.session: async, echo, machine.call.read, machine.call.send, machine.call.cancel]
port:
  input: true
  output: true
  limits: {messages: 100, bytes: 1048576, pending: 16}
---
export default async function(input,tools,context){
  const work=tools['acp.session']({operation:'prompt',content:input,tools:context.catalog().filter(item=>item.name==='echo').map(({binding,operation,...definition})=>definition)});
  void work.catch(()=>{});
  const receipt=await context.receipt(work);
  let after=0;
  for(;;){
    const page=await tools["machine.call.read"]({call:receipt.callId,after,limit:8,wait:1000});after=page.cursor;
    for(const record of page.records){
      if(record.direction!=='output' || record.content.type!=='acp.tool_request')continue;
      const event=record.content;
      if(event.name!=='echo')throw new Error('Not offered');
      const called=tools[event.name](event.args),accepted=await context.receipt(called);
      let outcome;try{outcome={status:'completed',content:await called}}catch(error){outcome=error.outcome}
      await tools["machine.call.send"]({call:receipt.callId,content:{type:'acp.tool_result',request:event.request,call:accepted.callId,outcome}});
    }
    if(page.outcome && !page.more)break;
  }
  return await work;
}`
  const root=await machine.prepare(buildComposition([{path:'bridge.md',content:source}],'bridge',[],permissions),permissions)
  const id=await machine.invoke(root,'bridge','berry-tool',{calls:64,steps:128,concurrency:4,deadline:Date.now()+15000})
  const outcome=await machine.run(id)
  assert.equal(outcome.status,behavior==='unknown' ? 'unknown' : 'completed',JSON.stringify(outcome))
  assert.equal(invocations.length,1)
  const call=machine.inspect(id).calls.find(call=>call.target?.id==='echo')!
  assert.deepEqual(invocations,[{args:'Native tool input',id:call.id}])
  const trace=await f.trace(),response=trace.find(event=>event.type==='mcp-result')
  assert.deepEqual(trace.find(event=>event.type==='mcp-tools').names,['echo'])
  assert.equal(call.outcome?.status,behavior)
  if(behavior==='unknown'){
    assert.equal(response,undefined)
    const original=machine.inspect(id).calls.find(call=>call.target?.id==='acp.session')!,binding=f.resource.sessionBinding
    assert.ok('tool' in binding)
    const signal=new AbortController().signal
    await continued(binding.tool.execute({operation:'prompt',session:original.id,content:'Continue after unknown',tools:[]},{id:'after-mcp-loss',signal,port:port(signal).io}))
    assert.deepEqual((await f.trace()).filter(item=>item.type==='prompt').map(item=>item.text),['berry-tool','Continue after unknown'])
    assert.equal(machine.inspect(id).calls.find(call=>call.target?.id==='echo')!.outcome?.status,'unknown','Continuing the session never settles the uncertain Berry call')
    assert.equal(invocations.length,1)
  } else {
    assert.deepEqual(JSON.parse(response.result.content[0].text),await machine.outcome(call.outcome!))
    assert.equal(response.result.isError,behavior==='failed')
  }
})

test('the shipped conversation delegates only its captured tools across simultaneous native sessions in the same workspace',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: true, tools: true, attachments: false}),code=new JavaScript(),invocations:string[]=[],runs:Promise<unknown>[]=[],controls=["machine.call.read","machine.call.send","machine.call.cancel","machine.user.request","machine.user.terminal","machine.ui.unpublish","machine.session.read"]
  const supplied = Array.from({length: 80}, (_, index) => 'operation_' + index)
  const presentation=["machine.ui.publish","machine.ui.send","machine.session.state.read","machine.session.state.write","machine.catalog.read"]
  const permissions=['acp.session','echo','beta',...supplied,...controls,...presentation]
  let ui!:UIHost, resource!: ACPResource
  const machine=await compose(new MemoryStore(),machine=>{
    ui=new UIHost(machine,clock)
    resource = f.open({get: (collection, key) => machine.state!.get('acp-' + collection, key),
      set: (collection, key, version, value, signal) => machine.state!.set('acp-' + collection, key, version, value, signal),
      keys: (collection, ...args) => machine.state!.keys('acp-' + collection, ...args)}, undefined, machine.retain.bind(machine))
    return [machineTool(machine, {host: {platform: 'linux', architecture: 'x64', mode: 'local'}, environment: new Map(),
      components: async () => [], observations: () => [], harnesses: async () => undefined, now: () => clock.now()}),
      resource.sessionBinding,...supplied.map(name => ({id: name, version: '1', tool: {definition: {name, description: 'A complete provider schema. '.repeat(50)}, execute: async () => {throw new Error('Unrequested operation')}}})),...['echo','beta'].map(name=>testTool(async args=>{invocations.push(name);return {isError:false,content:args as Json}},name)),
      ...new Communication(machine,clock,permissions).bindings,...ui.bindings,...sessionTools(machine,ui.sessionScope)]
  },6,{clock,load:compositionLoader(new ModelCatalog([]),permissions,code)})
  t.after(async()=>{await resource.close();await machine.close();await Promise.allSettled(runs);await ui.close();await code.close()})
  const base=await readFile(new URL('../bundles/acp/conversation.md',import.meta.url),'utf8')
  for(const name of ['echo','beta']){
    const granted=['acp.session',name,...supplied,...controls,...presentation],source=base.replace('tools:\n','tools:\n  - '+name+'\n')
    const root=await machine.prepare(packageBundle(buildComposition([{path:'conversation.md',content:source}],'conversation',[],granted),
      {name:'test/mcp-'+name,version:'1'},{conversation:{entry:'conversation',title:name,description:'Scoped native MCP'}}),granted,{'acp.session':'acp.session'})
    await machine.selectInstallation(name,0,root)
  }
  const agents=new Agents(machine,{limits:{calls:128,steps:1024,concurrency:4,timeout:30000}},clock)
  const ids=await Promise.all(agents.list().map((agent,index)=>index===0
    ? agents.start(agent.id,'berry-tool','native-invocation-input') : agents.open(agent.id)))
  for(const [index,id] of ids.entries()){
    runs.push(machine.run(id).catch(()=>{}))
    if(index!==0)await machine.send(id,{id:'tool-'+id,content:'berry-tool'})
  }
  let responses:string[]=[]
  for(let i=0;i<1500;i++){
    responses=(await Promise.all(ids.map(async id=>(await machine.read(id,0,100)).records.filter(record=>record.direction==='output')
      .flatMap(record=>{const value=record.content as {type?:string;response?:{content:string}};return value.type==='response.completed' ? [value.response!.content] : []})))).flat()
    if(responses.length>=2)break
    await delay(10)
  }
  assert.equal(responses.length,2,JSON.stringify(ids.map(id=>machine.inspect(id))))
  assert.ok(responses.includes('Berry tool refused'));assert.ok(responses.some(text=>text.startsWith('Berry tool: ')))
  assert.deepEqual(invocations,['echo'])
  assert.equal((await f.trace()).filter(event=>event.type==='prompt' && event.text==='berry-tool').length,2,
    'Invocation input and later Port input each reach their original native session exactly once')
  const offered=(await f.trace()).filter(event=>event.type==='mcp-tools').map(event=>event.names)
  assert.equal(offered.length,2,'Each opened conversation keeps its original scoped MCP connection for its next turn')
  for(const names of offered){
    assert.deepEqual(names.filter((name:string)=>!presentation.includes(name) && !supplied.includes(name) && name!=='load'),names.includes('echo') ? ['echo'] : ['beta'])
    assert.equal(names.filter((name: string) => supplied.includes(name)).length, 80, 'The native peer receives the full catalog beyond the former 32 Tool and 64 KiB ceilings')
    assert.ok(!names.includes('call_tool'))
    assert.ok(!names.includes('load_tool'))
    for(const name of [...presentation,'load'])assert.ok(names.includes(name))
  }
  const interrupted=ids[0]!
  await machine.send(interrupted,{id:'cancelled-work',content:'hanging'})
  for(let i=0;i<1000 && !(await f.trace()).some(event=>event.type==='prompt'&&event.text==='hanging');i++)await delay(10)
  assert.ok((await f.trace()).some(event=>event.type==='prompt'&&event.text==='hanging'))
  await machine.cancel(interrupted)
  // Explicit continuation without input resumes the stopped thread.
  const continued=await machine.resume(interrupted,{calls:128,steps:1024,concurrency:4,deadline:clock.now()+30000})
  runs.push(machine.run(continued).catch(()=>{}))
  await machine.send(continued,{id:'continue-after-stop',content:'Continue after stop'})
  for(let i=0;i<1000 && !(await f.trace()).some(event=>event.type==='prompt'&&event.text==='Continue after stop');i++)await delay(10)
  const prompts=(await f.trace()).filter(event=>event.type==='prompt')
  assert.equal(prompts.filter(event=>event.text==='Continue after stop').length,1,'A stopped turn leaves the same native session usable')
  assert.equal(new Set(prompts.filter(event=>['hanging','Continue after stop'].includes(event.text)).map(event=>event.native)).size,1)
  assert.equal(prompts.filter(event=>event.text==='hanging').length,1)
  assert.equal((await machine.read(continued,0,100)).records.some(record=>(record.content as {recovery?:string}).recovery==='restart-session'),false)
})

async function shippedConversation(t: TestContext, prepare?: (home: string) => Promise<void>) {
  const f=await fixture(t, {interaction: true, authentication: true, workspace: true, tools: true, attachments: false}),code=new JavaScript(),runs:Promise<unknown>[]=[]
  await prepare?.(f.home)
  const controls=["machine.call.read","machine.call.send","machine.call.cancel","machine.user.request","machine.user.terminal","machine.ui.unpublish","machine.session.read"]
  const presentation=["machine.ui.publish","machine.ui.send","machine.session.state.read","machine.session.state.write","machine.catalog.read"]
  const permissions=['acp.session',...controls,...presentation]
  let ui!:UIHost, resource!: ACPResource
  const machine=await compose(new MemoryStore(),machine=>{
    ui=new UIHost(machine,clock)
    resource = f.open({get: (collection, key) => machine.state!.get('acp-' + collection, key),
      set: (collection, key, version, value, signal) => machine.state!.set('acp-' + collection, key, version, value, signal),
      keys: (collection, ...args) => machine.state!.keys('acp-' + collection, ...args)}, undefined, machine.retain.bind(machine))
    return [machineTool(machine, {host: {platform: 'linux', architecture: 'x64', mode: 'local'}, environment: new Map(),
      components: async () => [], observations: () => [], harnesses: async () => undefined, now: () => clock.now()}),
      resource.sessionBinding,...new Communication(machine,clock,permissions).bindings,...ui.bindings,...sessionTools(machine,ui.sessionScope)]
  },4,{clock,load:compositionLoader(new ModelCatalog([]),permissions,code)})
  t.after(async()=>{await resource.close();await machine.close();await Promise.allSettled(runs);await ui.close();await code.close()})
  const source=await readFile(new URL('../bundles/acp/conversation.md',import.meta.url),'utf8')
  const root=await machine.prepare(packageBundle(buildComposition([{path:'conversation.md',content:source}],'conversation',[],permissions),
    {name:'test/acp-continuation',version:'1'},{conversation:{entry:'conversation',title:'Harness',description:'Shipped conversation'}}),permissions,{'acp.session':'acp.session'})
  await machine.selectInstallation('harness',0,root)
  const agents=new Agents(machine,{limits:{calls:256,steps:2048,concurrency:4,timeout:60000}},clock)
  const id=await agents.open(agents.list()[0]!.id)
  runs.push(machine.run(id).catch(()=>{}))
  const records=async()=>{
    const all:Awaited<ReturnType<typeof machine.read>>['records'][number][]=[]
    for(let after=0;;){const page=await machine.read(id,after,100);all.push(...page.records);if(page.records.length<100)return all;after=page.records.at(-1)!.sequence}
  }
  const replies=async()=>(await records()).filter(record=>record.direction==='output'
    && (record.content as {type?:string}).type==='response.completed').map(record=>(record.content as {response:{content:Json}}).response.content)
  return {f,machine,id,replies,records}
}

test('the shipped conversation continues an interrupted turn in the same native session and answers the person',linux,async t=>{
  const {f,machine,id,replies,records:all}=await shippedConversation(t)
  await machine.send(id,{id:'lost',content:'loss'})
  for(let i=0;i<2000 && !(await replies()).some(content=>String(content).includes('Your previous turn was interrupted'));i++)await delay(10)
  const prompts=(await f.trace()).filter(event=>event.type==='prompt')
  assert.deepEqual(prompts.map(event=>event.text.slice(0,30)),['loss','Your previous turn was interru'])
  assert.equal(new Set(prompts.map(event=>event.native)).size,1,'The continuation uses the same native session')
  assert.ok((await replies()).some(content=>String(content).startsWith('Reply 2: Your previous turn was interrupted')))
  const records=await all()
  assert.ok(records.some(record=>(record.content as {title?:string}).title==='Interrupted'))
  assert.equal(records.some(record=>(record.content as {recovery?:string}).recovery==='restart-session'),false)
  // The plain form answers a question too: an option's name sent as text.
  await machine.send(id,{id:'approval',content:'permission'})
  for(let i=0;i<1000 && !(await machine.details(id)).calls.some(call=>call.target?.id==='machine.user.request' && call.outcome?.status==='completed');i++)await delay(10)
  await machine.send(id,{id:'plain-answer',content:'Do not write'})
  for(let i=0;i<1000 && !(await replies()).some(content=>String(content).includes('Permission: no'));i++)await delay(10)
  assert.ok((await replies()).some(content=>String(content).includes('Permission: no')))
  assert.deepEqual((await f.trace()).filter(event=>event.type==='permission').map(event=>event.outcome),[{outcome:'selected',optionId:'no'}])
  assert.equal((await f.trace()).filter(event=>event.type==='prompt' && event.text==='Do not write').length,0,'An answer is not sent as a prompt')
})

// Incident 2026-10-17: every step replayed the whole ACP conversation from a
// fresh heap, so a long conversation crossed the two-second compute deadline
// and failed. A finished request continues the conversation as a new position.
test('each finished turn continues the shipped conversation as a new position, so a step replays only its own turn',linux,async t=>{
  const {f,machine,id,replies}=await shippedConversation(t)
  const current=[] as number[]
  for(let n=1;n<=4;n++){
    const before=machine.inspect(id).position?.offset ?? 0
    await machine.send(id,{id:'turn-'+n,content:'Turn '+n})
    for(let i=0;i<2000 && !(await replies()).includes('Reply '+n+': Turn '+n);i++)await delay(10)
    // The new position settles once it waits for the next message with every call it made answered.
    const settled=()=>{const view=machine.inspect(id)
      return (view.position?.offset ?? 0)>before && view.waitingInput && view.calls.slice(view.position!.offset).every(call=>call.outcome)}
    for(let i=0;i<2000 && !settled();i++)await delay(10)
    const view=machine.inspect(id)
    assert.ok(settled(),'Turn '+n+' ends its position and the next one waits for input')
    current.push(view.calls.length-view.position!.offset)
  }
  assert.deepEqual((await replies()).filter(content=>String(content).startsWith('Reply ')),['Reply 1: Turn 1','Reply 2: Turn 2','Reply 3: Turn 3','Reply 4: Turn 4'])
  assert.deepEqual(new Set(current).size,1,'Each new position starts from the same few calls, however long the conversation')
  const trace=await f.trace()
  assert.deepEqual(trace.filter(event=>event.type==='prompt').map(event=>event.text),['Turn 1','Turn 2','Turn 3','Turn 4'],'Nothing is sent twice')
  assert.equal(trace.filter(event=>event.type==='new').length,1,'One native session serves every position')
})

test('without native restoration the shipped conversation answers that it cannot continue and starts fresh only on request',linux,async t=>{
  const {f,machine,id,replies,records}=await shippedConversation(t,async home=>{await writeFile(join(home,'no-resume'),'');await writeFile(join(home,'no-resume-mcp'),'')})
  await machine.send(id,{id:'lost',content:'loss'})
  const restart=async()=>(await records()).some(record=>(record.content as {recovery?:string}).recovery==='restart-session')
  for(let i=0;i<2000 && !(await restart());i++)await delay(10)
  assert.ok(await restart())
  assert.ok((await replies()).some(content=>String(content).startsWith('This agent session cannot continue')),'The person is told the turn cannot continue')
  assert.deepEqual((await f.trace()).filter(event=>event.type==='prompt').map(event=>event.text),['loss'],'A refused continuation reaches no agent')
  await machine.send(id,{id:'restart',content:{type:'conversation.restart'}})
  await machine.send(id,{id:'fresh',content:'Fresh task'})
  for(let i=0;i<2000 && !(await replies()).some(content=>String(content).includes('Reply 1: Fresh task'));i++)await delay(10)
  const prompts=(await f.trace()).filter(event=>event.type==='prompt')
  assert.deepEqual(prompts.map(event=>event.text),['loss','Fresh task'])
  assert.notEqual(prompts[0].native,prompts[1].native)
})

test('ACP file callbacks use the reviewed workspace, exact line windows and observed-version replacement',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: true, tools: false, attachments: false}),binding=f.resource.sessionBinding,signal=new AbortController().signal
  assert.ok('tool' in binding)
  let session:string|undefined
  for(const text of ['file-edit','file-conflict','file-unread','file-foreign','file-escape','file-window']) {
    await writeFile(join(f.directory,'acp-note.txt'),'First\r\nSecond 🍓\r\nThird\r\n')
    await writeFile(join(f.home,'acp-note.txt'),'Private profile\n')
    const channel=port(signal)
    const result=(await binding.tool.execute({operation:'prompt',content:text,...(session ? {session} : {})},{id:text,signal,port:channel.io})).content as {session:string;text:string}
    session=result.session
    const file=await readFile(join(f.directory,'acp-note.txt'),'utf8')
    if(text==='file-edit')assert.equal(file,'Updated through ACP\n')
    else if(text==='file-conflict')assert.equal(file,'External writer\n')
    else assert.equal(file,'First\r\nSecond 🍓\r\nThird\r\n')
    if(text==='file-window')assert.equal(result.text,'Second 🍓\r\n')
    else assert.match(result.text,text==='file-edit' ? /File written/ : /refused/)
    assert.equal(await readFile(join(f.home,'acp-note.txt'),'utf8'),'Private profile\n')
  }
  const trace=await f.trace()
  assert.ok(trace.filter(item=>item.type==='initialize').every(item=>item.capabilities.fs.readTextFile && item.capabilities.fs.writeTextFile))
  assert.deepEqual(trace.filter(item=>item.type==='file-read' && item.result).map(item=>item.result),
    [{content:'Second 🍓\r\n'},{content:'Second 🍓\r\n'},{content:'Second 🍓\r\n'}])
})

test('ACP terminal loss stops its original child; the session continues without running the lost command',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: true, tools: false, attachments: false}),binding=f.resource.sessionBinding,signal=new AbortController().signal
  assert.ok('tool' in binding)
  await assert.rejects(binding.tool.execute({operation:'prompt',content:'terminal-loss'},{id:'lost-command',signal,port:port(signal).io}),/interrupted/)
  const original=await f.computer.attach('lost-command:terminal:1');await original.done
  assert.equal(original.finished,true);assert.equal(original.cleanupFailure,undefined)
  await continued(binding.tool.execute({operation:'prompt',session:'lost-command',content:'Continue after loss'},
    {id:'after-loss',signal,port:port(signal).io}))
  await delay(1600)
  assert.equal(await readFile(join(f.directory,'terminal-late.txt'),'utf8').catch(()=>null),null)
  assert.deepEqual((await f.trace()).filter(event=>event.type==='prompt').map(event=>event.text),['terminal-loss','Continue after loss'])
})

test('ACP terminal completion before its creation reply retains the original output and confirmed exit',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: true, tools: false, attachments: false}),binding=f.resource.sessionBinding,signal=new AbortController().signal
  assert.ok('tool' in binding)
  const own=f.computer.own.bind(f.computer)
  f.computer.own=async(...args)=>{
    const process=await own(...args)
    if(args[0]==='terminal-tail:terminal:1')await process.done
    return process
  }
  const channel=port(signal)
  const outcome:ToolResult=await binding.tool.execute({operation:'prompt',content:'terminal-tail'},{id:'terminal-tail',signal,port:channel.io}).catch(async(error:unknown):Promise<never>=>{
    t.diagnostic(JSON.stringify({error:errorDiagnostic(error),peer:await f.trace(),events:channel.events}))
    throw error
  })
  assert.equal((outcome.content as {text:string}).text,'Terminal released')
  const output=(await f.trace()).find(item=>item.type==='terminal-output')
  assert.deepEqual(output.result,{output:'🍓Z',truncated:true,exitStatus:{exitCode:0}})
  assert.equal((await f.trace()).filter(item=>item.type==='terminal-create').length,1)
})

test('ACP refuses a lost stdin-close receipt while the original terminal is still running',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: true, tools: false, attachments: false}),binding=f.resource.sessionBinding,signal=new AbortController().signal
  assert.ok('tool' in binding)
  const own=f.computer.own.bind(f.computer)
  let inputAttempts=0
  f.computer.own=async(...args)=>{
    const process=await own(...args)
    if(args[0]==='terminal-uncertain:terminal:1')process.write=async()=>{inputAttempts++;throw new Error('Controlled missing input receipt')}
    return process
  }
  await assert.rejects(binding.tool.execute({operation:'prompt',content:'terminal-kill'},
    {id:'terminal-uncertain',signal,port:port(signal).io}),/interrupted/)
  const original=await f.computer.attach('terminal-uncertain:terminal:1');await original.done
  assert.equal(original.finished,true);assert.equal(original.cleanupFailure,undefined)
  assert.equal(inputAttempts,1,'An uncertain close never repeats input')
  const trace=await f.trace()
  assert.equal(trace.filter(item=>item.type==='prompt').length,1)
  assert.equal(trace.some(item=>item.type==='terminal-create' && item.result?.terminalId),false)
})

test('ACP terminal create, tail output, wait, kill and release share original durable processes and reject foreign or released handles',linux,async t=>{
  const f=await fixture(t,{interaction:true,authentication:true,workspace:true,tools:false,attachments:false}),binding=f.resource.sessionBinding,signal=new AbortController().signal
  const own = f.computer.own.bind(f.computer)
  t.mock.method(f.computer, 'own', async (...args: Parameters<typeof own>) => {
    try {return await own(...args)} catch (error) {t.diagnostic(JSON.stringify({owner: args[0], error: errorDiagnostic(error)})); throw error}
  })
  assert.ok('tool' in binding)
  for(const content of ['terminal-tail','terminal-kill']) {
    const channel=port(signal)
    const outcome:ToolResult=await binding.tool.execute({operation:'prompt',content},{id:content,signal,port:channel.io}).catch(async(error:unknown):Promise<never>=>{
      t.diagnostic(JSON.stringify({content,error:errorDiagnostic(error),peer:await f.trace(),events:channel.events}))
      throw error
    })
    assert.equal((outcome.content as {text:string}).text,'Terminal released')
    assert.ok(channel.events.some(item=>(item.content as {type:string}).type==='acp.terminal'))
    const process=await f.computer.attach(content+':terminal:1');await process.done
    assert.equal(process.finished,true);assert.equal(process.cleanupFailure,undefined)
  }
  const trace=await f.trace()
  assert.ok(trace.filter(item=>item.type==='initialize').every(item=>item.capabilities.terminal===true))
  const output=trace.filter(item=>item.type==='terminal-output')
  assert.deepEqual(output[0].result,{output:'🍓Z',truncated:true,exitStatus:{exitCode:0}})
  assert.ok(output[1].result.exitStatus.signal || output[1].result.exitStatus.exitCode!==0)
  assert.equal(trace.filter(item=>['terminal-foreign','terminal-stale'].includes(item.type) && item.error.code===-32602).length,4)
  await delay(1600)
  await assert.rejects(readFile(join(f.directory,'terminal-late.txt')),/ENOENT/)
})

for (const content of ['form','link']) test(`interactive ${content} decline and cancellation stay distinct; late completion cannot manufacture consent`,linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: false, workspace: false, tools: false, attachments: false}),binding=f.resource.sessionBinding
  assert.ok('tool' in binding)
  for (const action of ['decline','cancel','abort'] as const) {
    const controller=new AbortController()
    const channel=port(controller.signal,event=>{
      const value=event as {type:string;request:string}
      if(value.type!=='acp.interaction')return
      if(action==='abort')controller.abort()
      else channel.send({type:'acp.interaction',request:value.request,answer:{action}})
    })
    const pending: Promise<ToolResult>=binding.tool.execute({operation:'prompt',content},{id:'answer-'+action,signal:controller.signal,port:channel.io}).catch(async error=>{
      t.diagnostic(JSON.stringify({action,error:errorDiagnostic(error),trace:await f.trace()}));throw error
    })
    if(action==='abort')assert.equal(((await pending).content as {result:{stopReason:string}}).result.stopReason,'cancelled')
    else assert.match(JSON.stringify((await pending).content),new RegExp('Interaction: '+action))
    assert.equal(channel.events.some(item=>(item.content as {type:string}).type==='acp.interaction_completed'),false)
  }
  assert.deepEqual((await f.trace()).filter(item=>item.type==='elicitation').map(item=>item.result?.action).slice(0,2),['decline','cancel'])
  assert.equal((await f.trace()).some(item=>item.type==='elicitation' && item.result?.action==='accept'),false)
})

test('a question the agent withdraws closes alone; the turn continues and can ask again',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: false, workspace: false, tools: false, attachments: false}),binding=f.resource.sessionBinding,signal=new AbortController().signal
  const channel:ReturnType<typeof port>=port(signal,content=>{
    const event=content as {type?:string;request?:string}
    if(event.type==='acp.interaction' && event.request==='interaction-2')
      channel.send({type:'acp.interaction',request:'interaction-2',answer:{action:'decline'}})
  })
  assert.ok('tool' in binding)
  const result=await binding.tool.execute({operation:'prompt',content:'form-native-cancel'},{id:'cancel-question',signal,port:channel.io})
  assert.equal((result.content as {result:{stopReason:string}}).result.stopReason,'cancelled')
  const events=channel.events.map(item=>item.content as {type:string;request?:string;reason?:string})
  assert.deepEqual(events.filter(item=>item.type==='acp.interaction').map(item=>item.request),['interaction-1','interaction-2'])
  assert.deepEqual(events.filter(item=>item.type==='acp.interaction_closed').map(item=>[item.request,item.reason]),[['interaction-1','withdrawn']])
  assert.deepEqual((await f.trace()).find(item=>item.type==='late-question')?.result,{action:'decline'})
  assert.equal((await f.trace()).some(item=>item.type==='cancel'),false,'Withdrawing one question never cancels the turn')
})

test('session inspect and select/boolean changes use native declarations without inference and reject stale choices', linux, async t => {
  const f = await fixture(t), binding = f.resource.sessionBinding, signal = new AbortController().signal
  assert.ok('tool' in binding)
  const run = async (args: Json, id: string) => (await binding.tool.execute(args, {id, signal, port: port(signal).io})).content as {
    session: string; status: string; settings: ConversationSettings; configuration: ACPSessionConfiguration; message?: string}
  const first = await run({operation: 'inspect'}, 'inspect')
  assert.equal(first.status, 'completed')
  assert.deepEqual(first.settings.options.map(item => item.id), ['engine', 'focus'])
  assert.deepEqual(first.settings.attachments, ['link', 'image', 'audio', 'file'])
  const chosen = await run({operation: 'configure', session: first.session, revision: first.settings.revision, id: 'engine', value: 'careful'}, 'choose')
  assert.equal(chosen.settings.options[0]!.value, 'careful')
  const stale = await run({operation: 'configure', session: first.session, revision: first.settings.revision, configuration: chosen.configuration, id: 'engine', value: 'fast'}, 'stale')
  assert.equal(stale.status, 'refused'); assert.match(stale.message!, /changed/)
  assert.equal((await f.trace()).filter(item => item.type === 'configure').length, 1)
  const unsupported = await run({operation: 'configure', session: first.session, revision: chosen.settings.revision, configuration: chosen.configuration, id: 'engine', value: 'invented'}, 'unsupported')
  assert.equal(unsupported.status, 'refused')
  const focused = await run({operation: 'configure', session: first.session, revision: chosen.settings.revision, configuration: chosen.configuration, id: 'focus', value: true}, 'focus')
  assert.equal(focused.settings.options[1]!.value, true)
  assert.equal((await f.trace()).filter(item => item.type === 'prompt').length, 0)
  const writes = (await f.trace()).filter(item => item.type === 'configure')
  assert.ok(writes.every(item => ['careful', true].includes(item.params.value)))
  assert.equal(writes.at(-1)!.params.type, 'boolean')
  await f.resource.close()
  const restored = f.open(new State(f.history)).sessionBinding
  assert.ok('tool' in restored)
  assert.equal(((await f.state.get('sessions', first.session)).value as {native: string | null}).native, null, 'Metadata alone does not attest durable native history')
  await restored.tool.execute({operation: 'prompt', session: first.session, configuration: focused.configuration, content: 'First actual message'}, {id: 'first-prompt', signal, port: port(signal).io})
  const loaded = (await restored.tool.execute({operation: 'inspect', session: first.session}, {id: 'restored', signal, port: port(signal).io})).content as typeof first
  assert.deepEqual(loaded.settings, focused.settings)
  await refused(f.tool(f.open()).execute({text: 'Do not adopt another contract', session: first.session}, {id: 'wrong-contract', signal, port: port(signal).io}))
})

test('multipart dispatch preserves ordered bytes and links; unsupported input refuses the whole prompt and leaves continuity usable', linux, async t => {
  const f = await fixture(t), signal = new AbortController().signal
  let binding = f.resource.sessionBinding
  assert.ok('tool' in binding)
  const run = (args: Json, id: string) => {
    assert.ok('tool' in binding)
    return binding.tool.execute(args, {id, signal, port: port(signal).io})
      .catch(error => {t.diagnostic(JSON.stringify({id, error: errorDiagnostic(error)})); throw error})
  }
  const raw = Buffer.alloc(3 * 1048576 - 7, 0x5a).toString('base64')
  const content = {parts: [{text: 'Inspect all parts'}, {mediaType: 'image/png', raw}, {mediaType: 'audio/wav', raw: 'YWJj'},
    {mediaType: 'application/pdf', raw: 'ZmlsZQ==', filename: 'document.pdf'}, {mediaType: 'text/plain', url: 'https://example.test/reference', filename: 'Reference'}]}
  const first = await run({operation: 'prompt', content}, 'multipart')
  assert.equal((first.content as {status: string}).status, 'completed')
  const parts = (await f.trace()).find(item => item.type === 'prompt').parts
  assert.deepEqual(parts.map((part: {type: string}) => part.type), ['text', 'image', 'audio', 'resource', 'resource_link'])
  assert.equal(parts[1].data, raw)
  assert.equal(parts[3].resource.blob, 'ZmlsZQ==')
  assert.match(parts[3].resource.uri, /^urn:berry:attachment:[a-f0-9]{64}$/)
  assert.equal(parts[4].uri, 'https://example.test/reference')
  await f.resource.close()
  binding = f.open().sessionBinding
  assert.ok('tool' in binding)
  await writeFile(join(f.home, 'capabilities.json'), '{}')
  const refused = await run({operation: 'prompt', session: 'multipart', content}, 'refused')
  assert.equal((refused.content as {status: string}).status, 'refused')
  assert.equal((await f.trace()).filter(item => item.type === 'prompt').length, 1, 'No text fallback was dispatched')
  const final = await run({operation: 'prompt', session: 'multipart', content: 'Text remains available'}, 'plain')
  assert.equal((final.content as {text: string}).text, 'Reply 2: Text remains available')
})

test('explicit configuration survives process-local native settings; changed declarations refuse before inference', linux, async t => {
  const f = await fixture(t), binding = f.resource.sessionBinding, signal = new AbortController().signal
  assert.ok('tool' in binding)
  await writeFile(join(f.home, 'transient-config'), '')
  const run = async (args: Json, id: string) => (await binding.tool.execute(args, {id, signal, port: port(signal).io})).content as {
    settings: ConversationSettings; configuration: ACPSessionConfiguration; status: string}
  const initial = await run({operation: 'inspect'}, 'initial')
  const selected = await run({operation: 'configure', session: 'initial', revision: initial.settings.revision, id: 'engine', value: 'careful'}, 'select')
  const chosen = await run({operation: 'configure', session: 'initial', revision: selected.settings.revision, configuration: selected.configuration,
    id: 'focus', value: true}, 'focus')
  const final = await run({operation: 'prompt', session: 'initial', configuration: chosen.configuration, content: 'Use my selection'}, 'send')
  assert.equal(final.status, 'completed')
  const prompted = (await f.trace()).filter(item => item.type === 'prompt')
  assert.equal(prompted.length, 1)
  assert.deepEqual(prompted[0].settings.map((item: {currentValue: Json}) => item.currentValue), ['careful', true])
  const wrong = chosen.configuration.map(item => ({...item, declaration: 'sha256:' + '0'.repeat(64)}))
  const refused = await run({operation: 'prompt', session: 'initial', configuration: wrong, content: 'Do not send under a different declaration'}, 'refuse')
  assert.equal(refused.status, 'refused')
  assert.equal((await f.trace()).filter(item => item.type === 'prompt').length, 1)
})

for (const operation of ['prompt','inspect']) for (const foreign of [false,true]) test(`session updates after ${operation} completion stay inert and ${foreign ? 'reject foreign identity' : 'preserve the confirmed result'}`,linux,async t=>{
  const f=await fixture(t),binding=f.resource.sessionBinding,signal=new AbortController().signal
  assert.ok('tool' in binding)
  if(operation==='inspect')await writeFile(join(f.home,'late-metadata'),foreign ? 'foreign' : 'original')
  const channel=port(signal),original=channel.io.emit
  channel.io.emit=async value=>{
    const receipt=await original(value)
    if((value.content as {type?:string}).type==='acp.result'){
      await writeFile(join(f.home,'result-admitted'),'')
      // Keep result admission open while the independent process observes it
      // and publishes post-response updates. No model or effect is replayed.
      const deadline=Date.now()+1000
      while(!(await f.trace()).some(event=>event.type==='late-session-sent')){
        assert.ok(Date.now()<deadline);await delay(5)
      }
      await delay(50)
    }
    return receipt
  }
  const work=binding.tool.execute(operation==='inspect' ? {operation} : {operation:'prompt',content:foreign ? 'late-session-foreign' : 'late-session'},
    {id:'post-response',signal,port:channel.io})
  if(foreign){
    await assert.rejects(work,/interrupted/)
    assert.ok(channel.events.some(event=>(event.content as {type?:string}).type==='acp.update_refused'))
  } else {
    const result=(await work).content as {text:string;settings:ConversationSettings;configuration:ACPSessionConfiguration}
    assert.equal(result.text,operation==='prompt' ? 'Confirmed answer' : '')
    const late=channel.events.filter(event=>(event.content as {type?:string;phase?:string}).type==='acp.update'
      && (event.content as {phase?:string}).phase==='finished')
    assert.ok(late.length <= 4)
    if(operation==='inspect')await rm(join(f.home,'late-metadata'))
    const next = port(signal)
    const continuation=(await binding.tool.execute({operation:'prompt',session:'post-response',content:'Next'},
      {id:'after-completion',signal,port:next.io})).content as {text:string;settings:ConversationSettings;configuration:ACPSessionConfiguration}
    const idle = next.events.filter(event => (event.content as {type?:string;phase?:string}).type === 'acp.update'
      && (event.content as {phase?:string}).phase === 'idle'
      && (event.content as {native:{update:{sessionUpdate:string}}}).native.update.sessionUpdate !== 'available_commands_update')
    assert.equal(late.length + idle.length, 4, 'Every late update stays with its original connection and next admitted use')
    assert.equal(continuation.settings.options.find(option=>option.id==='focus')?.value,true)
    assert.equal(continuation.configuration.find(option=>option.id==='focus')?.value,true)
    assert.equal(continuation.text,operation==='prompt' ? 'Reply 2: Next' : 'Reply 1: Next')
  }
})

test('a foreign session fences following callbacks before waiting for diagnostic admission',linux,async t=>{
  const f=await fixture(t, {interaction: true, authentication: true, workspace: true, tools: false, attachments: false}),binding=f.resource.sessionBinding,signal=new AbortController().signal
  assert.ok('tool' in binding)
  const channel=port(signal),emit=channel.io.emit
  channel.io.emit=async value=>{
    const receipt=await emit(value)
    if((value.content as {type?:string}).type==='acp.update_refused')await delay(150)
    return receipt
  }
  await assert.rejects(binding.tool.execute({operation:'prompt',content:'foreign-callback'},
    {id:'foreign-fence',signal,port:channel.io}),/interrupted/)
  assert.ok(channel.events.some(event=>(event.content as {type?:string}).type==='acp.update_refused'))
  assert.equal(channel.events.some(event=>(event.content as {type?:string}).type==='acp.file_requested'),false)
  await assert.rejects(readFile(join(f.directory,'foreign-following.txt')),/ENOENT/)
})

test('attachment-aware ACP dispatch delivers binary bytes to an independent native reader and retains the file across reopen', linux, async t => {
  const f = await fixture(t, {interaction: true, authentication: true, workspace: true, tools: true, attachments: true}), binding = f.resource.sessionBinding, signal = new AbortController().signal
  assert.ok('tool' in binding)
  await writeFile(join(f.home, 'capabilities.json'), '{}')
  const raw = Buffer.from('%PDF-1.4\nBinary document\x00\xff').toString('base64')
  const content = {parts: [{text: 'read-attachments'}, {mediaType: 'application/pdf', filename: 'report.pdf', raw}]}
  const channel = port(signal)
  const result = await binding.tool.execute({operation: 'prompt', content, tools: []}, {id: 'pdf', signal, port: channel.io})
  assert.equal(result.isError, false)
  assert.deepEqual(JSON.parse((result.content as {text: string}).text), [{name: 'report.pdf', bytes: raw}])
  const original = (await f.trace()).find(item => item.type === 'prompt').parts.find((part: {type: string}) => part.type === 'resource_link')
  assert.ok(channel.events.some(event => (event.content as {type?: string}).type === 'acp.attachment'))
  await f.resource.close()
  const reopened = f.open().sessionBinding; assert.ok('tool' in reopened)
  const next = await reopened.tool.execute({operation: 'prompt', session: 'pdf', content: 'Continue', tools: []},
    {id: 'after-pdf', signal, port: port(signal).io})
  assert.equal(next.isError, false)
  assert.equal((await readFile(new URL(original.uri))).toString('base64'), raw)
  assert.equal((await f.trace()).filter(item => item.type === 'prompt').length, 2)
})

test('a corrupt retained attachment refuses the whole prompt and leaves confirmed native continuity usable', linux, async t => {
  const f = await fixture(t, {interaction: true, authentication: true, workspace: true, tools: true, attachments: true}), binding = f.resource.sessionBinding, signal = new AbortController().signal
  assert.ok('tool' in binding)
  const values = new Map<string, Json>()
  const retained = await retainFile(async value => {const id = address(value); values.set(id, value); return id},
    (async function* () {yield Buffer.from('original')})(), {mediaType: 'application/pdf', filename: 'file.pdf'})
  values.set(retained.manifest.chunks[0]!.$ref, Buffer.from('tampered').toString('base64'))
  const result = await binding.tool.execute({operation: 'prompt', tools: [], content: {parts: [{text: 'Do not send alone'},
    {file: retained.file, bytes: 8, mediaType: 'application/pdf', filename: 'file.pdf'}]}},
    {id: 'corrupt-file', signal, memory: {get: async id => values.get(id)!}, port: port(signal).io})
  assert.equal((result.content as {status: string}).status, 'refused')
  assert.equal((await f.trace()).filter(item => item.type === 'prompt').length, 0)
  const next = await binding.tool.execute({operation: 'prompt', session: 'corrupt-file', content: 'Text still works', tools: []},
    {id: 'after-corrupt', signal, port: port(signal).io})
  assert.equal(next.isError, false)
  assert.equal((await f.trace()).filter(item => item.type === 'prompt').length, 1)
})

test('text attachments preserve Unicode and use ACP text resources; invalid encodings cannot become a partial prompt', () => {
  const text = '\ufeffBerry café 🍓\r\nSecond line\r\n', raw = Buffer.from(text).toString('base64')
  const capabilities = {promptCapabilities: {embeddedContext: true}}
  for (const mediaType of ['text/plain', 'text/markdown; charset=UTF-8', 'application/json', 'application/example+json', 'application/xml']) {
    const result = acpSessionPrompt({parts: [{mediaType, raw, filename:'note.txt'}]}, capabilities)[0]!
    assert.equal(result.type, 'resource')
    if (result.type !== 'resource') throw new Error('Missing embedded resource')
    assert.equal('text' in result.resource ? result.resource.text : undefined, text)
    assert.equal('blob' in result.resource, false)
    assert.equal(result.resource.mimeType, mediaType)
  }
  for (const part of [{mediaType:'text/plain',raw:'/w=='}, {mediaType:'text/plain; charset=iso-8859-1',raw},
    {mediaType:'text/plain; charset=us-ascii',raw}])
    assert.throws(() => acpSessionPrompt({parts:[{text:'Never send without the attachment'},part]},capabilities), /Nothing was sent/)
  const profile: HarnessProfile = new ClaudeCodeProfile(), blob = profile.embeddedResources.includes('blob')
  assert.equal(blob, false)
  assert.deepEqual(acpSessionSettings('native', {}, capabilities, blob).attachments, ['link','text-file'])
  assert.throws(() => acpSessionPrompt({parts:[{text:'Never send alone'},{mediaType:'application/pdf',raw:'JVBERg=='}]},capabilities,blob), /Nothing was sent/)
  assert.equal(acpSessionPrompt({parts:[{mediaType:'text/plain',raw}]},capabilities,blob)[0]!.type, 'resource')
})

test('session content validates exact envelopes, MIME and HTTPS references before dispatch, and leaves size to the frame', () => {
  for (const content of ['', {parts: []}, {parts: [{mediaType: 'image/png', raw: 'not canonical'}]},
    {parts: [{mediaType: 'text/plain', url: 'file:///private'}]}, {parts: [{mediaType: 'text/plain', url: 'https://user:secret@example.test'}]}])
    assert.throws(() => readACPSessionOperation({operation: 'prompt', content}))
  // ACP sets no size on content: long text and a large attachment are valid prompts.
  for (const content of [{parts: [{mediaType: 'application/pdf', raw: Buffer.alloc(3 * 1048576 + 1).toString('base64')}]}, 'x'.repeat(65537)])
    assert.equal(readACPSessionOperation({operation: 'prompt', content}).operation, 'prompt')
  assert.throws(() => acpSessionPrompt({parts: [{text: 'Never dispatch alone'}, {mediaType: 'image/png', raw: 'YWJj'}]}, {}), /Nothing was sent/)
  assert.deepEqual(acpSessionPrompt({parts: [{mediaType: 'text/plain', url: 'https://example.test'}]}, {}),
    [{type: 'resource_link', uri: 'https://example.test', name: 'Attachment', mimeType: 'text/plain'}])
})

test('ACP v1 modes are a declared fallback; an explicit empty config list takes precedence', linux, async t => {
  const f = await fixture(t), signal = new AbortController().signal
  let binding = f.resource.sessionBinding
  assert.ok('tool' in binding)
  await writeFile(join(f.home, 'modes-only'), '')
  const run = async (args: Json, id: string) => {
    assert.ok('tool' in binding)
    return (await binding.tool.execute(args, {id, signal, port: port(signal).io})).content as {
      settings: ConversationSettings; configuration: ACPSessionConfiguration; status: string}
  }
  const initial = await run({operation: 'inspect'}, 'mode-inspect')
  assert.deepEqual(initial.settings.options.map(option => option.id), ['mode'])
  const chosen = await run({operation: 'configure', session: 'mode-inspect', revision: initial.settings.revision, id: 'mode', value: 'careful'}, 'choose-mode')
  assert.equal(chosen.settings.options[0]!.value, 'careful')
  await run({operation: 'prompt', session: 'mode-inspect', configuration: chosen.configuration, content: 'Use the selected mode'}, 'mode-prompt')
  assert.equal((await f.trace()).find(item => item.type === 'prompt').settings[0].currentValue, 'careful')
  await f.resource.close()
  binding = f.open().sessionBinding
  assert.ok('tool' in binding)
  await writeFile(join(f.home, 'empty-config'), '')
  const empty = await run({operation: 'inspect', session: 'mode-inspect'}, 'empty')
  assert.deepEqual(empty.settings.options, [])
  const refused = await run({operation: 'configure', session: 'mode-inspect', revision: empty.settings.revision, id: 'mode', value: 'fast'}, 'no-mode')
  assert.equal(refused.status, 'refused')
  assert.equal((await f.trace()).filter(item => item.type === 'mode').length, 1, 'A retained connection does not reapply an unchanged setting')
})

test('the complete setter response replaces an interim native configuration notification', linux, async t => {
  const f = await fixture(t), binding = f.resource.sessionBinding, signal = new AbortController().signal
  assert.ok('tool' in binding)
  await writeFile(join(f.home, 'interim-config'), '')
  const first = (await binding.tool.execute({operation: 'inspect'}, {id: 'before', signal, port: port(signal).io})).content as {settings: ConversationSettings}
  const changed = (await binding.tool.execute({operation: 'configure', session: 'before', revision: first.settings.revision, id: 'focus', value: true},
    {id: 'after', signal, port: port(signal).io})).content as {settings: ConversationSettings}
  assert.equal(changed.settings.options[1]!.value, true)
})

test('loss after applying a native setting releases the session and never retries that mutation', linux, async t => {
  const f = await fixture(t), binding = f.resource.sessionBinding, signal = new AbortController().signal
  assert.ok('tool' in binding)
  const first = (await binding.tool.execute({operation: 'inspect'}, {id: 'initial', signal, port: port(signal).io})).content as {settings: ConversationSettings}
  await writeFile(join(f.home, 'lose-config'), '')
  await assert.rejects(binding.tool.execute({operation: 'configure', session: 'initial', revision: first.settings.revision, id: 'focus', value: true},
    {id: 'uncertain-change', signal, port: port(signal).io}), /interrupted/)
  await rm(join(f.home, 'lose-config'))
  const restored = f.open(new State(f.history)).sessionBinding
  assert.ok('tool' in restored)
  const reopened = (await continued(restored.tool.execute({operation: 'inspect', session: 'initial'}, {id: 'reopen', signal, port: port(signal).io}))).content as {settings: ConversationSettings}
  assert.equal(reopened.settings.options.find(option => option.id === 'focus')?.value, true, 'The native record, not a repeated mutation, shows the applied setting')
  assert.equal((await f.trace()).filter(item => item.type === 'configure').length, 1)
  assert.equal((await f.trace()).filter(item => item.type === 'prompt').length, 0)
  assert.equal(((await f.state.get('sessions', 'initial')).value as {pending: string | null}).pending, null)
})

test('ACP text uses exact native continuity, inert loaded history and selective environment across process reopen', linux, async t => {
  const f = await fixture(t), signal = new AbortController().signal, one = port(signal)
  const first = await f.tool(f.resource).execute({text: 'First'}, {id: 'first', signal, port: one.io})
  assert.deepEqual(first.content, {session: 'first', text: 'Reply 1: First', result: {stopReason: 'end_turn'}})
  await f.resource.close()
  // Reconstruction from the same accepted History, not a second session store.
  const restored = new State(f.history), resource = f.open(restored), two = port(signal)
  const second = await f.tool(resource).execute({text: 'Second', session: 'first'}, {id: 'second', signal, port: two.io})
  assert.deepEqual(second.content, {session: 'first', text: 'Reply 2: Second', result: {stopReason: 'end_turn'}})
  assert.ok(two.events.some(event => (event.content as {phase?: string}).phase === 'history'))
  const trace = await f.trace(), prompts = trace.filter(event => event.type === 'prompt')
  assert.equal(prompts.length, 2); assert.equal(prompts[0].native, prompts[1].native)
  assert.ok(trace.filter(event => event.type === 'process').every(event => !event.sentinel && !event.injected))
  assert.equal((await f.state.get('sessions', 'first')).value && ((await f.state.get('sessions', 'first')).value as {pending: Json}).pending, null)
  await refused(f.tool(resource).execute({text: 'Foreign', session: 'native-other'}, {id: 'foreign', signal, port: two.io}))
  assert.equal((await f.trace()).filter(event => event.type === 'prompt').length, 2)
})

test('native permission accepts only a current once option; stale and permanent replies cannot authorize it', linux, async t => {
  const f = await fixture(t), controller = new AbortController()
  const channel = port(controller.signal, value => {
    const event = value as {type: string; request: string; options: {optionId: string}[]; presentation: unknown}
    if (event.type === 'acp.permission') {
      assert.deepEqual(event.options.map(option => option.optionId), ['yes', 'no'])
      // The person reads a plain question naming the agent they added, never the operation's JSON.
      assert.deepEqual(event.presentation, {question: 'Allow Independent ACP peer to do this?', details: 'Write a controlled fixture file',
        options: [{id: 'choice_0', label: 'Write file'}, {id: 'choice_1', label: 'Do not write'}], multiple: false, allowText: false})
      channel.send({type: event.type, request: 'older', option: 'yes'})
      channel.send({type: event.type, request: event.request, option: 'forever'})
      channel.send({type: event.type, request: event.request, option: 'no'})
    }
  })
  const result = await f.tool(f.resource).execute({text: 'permission'}, {id: 'permission', signal: controller.signal, port: channel.io})
  assert.equal((result.content as {text: string}).text, 'Permission: no')
  assert.equal(channel.events.filter(event => (event.content as {type: string}).type === 'acp.input_refused').length, 2)
  assert.deepEqual((await f.trace()).filter(event => event.type === 'permission').map(event => event.outcome), [{outcome: 'selected', optionId: 'no'}])
})

test('lost prompt, wrong-session update and oversized protocol frame release the session after cleanup without replay', linux, async t => {
  for (const text of ['loss', 'foreign', 'overflow']) {
    const f = await fixture(t), signal = new AbortController().signal, channel = port(signal)
    await assert.rejects(f.tool(f.resource).execute({text}, {id: 'original', signal, port: channel.io}), /interrupted/)
    if (text === 'loss') assert.match(JSON.stringify(channel.events), /Partial before loss/)
    const resource = f.open(new State(f.history))
    assert.equal(await f.tool(resource).recover!({text}, {id: 'original', signal, port: channel.io}), undefined)
    await continued(f.tool(resource).execute({text: 'Continue', session: 'original'}, {id: 'later', signal, port: port(signal).io}))
    assert.deepEqual((await f.trace()).filter(event => event.type === 'prompt').map(event => event.text), [text, 'Continue'])
    assert.equal(((await f.state.get('sessions', 'original')).value as {pending: string | null}).pending, null)
  }
})

test('baseline ACP works without optional restoration and refuses a lost session without replacement', linux, async t => {
  const f = await fixture(t), signal = new AbortController().signal, channel = port(signal)
  await writeFile(join(f.home, 'no-resume'), '')
  const binding = f.resource.sessionBinding
  assert.ok('tool' in binding)
  assert.equal((await binding.tool.execute({operation: 'inspect'}, {id: 'baseline', signal, port: channel.io})).isError, false)
  for (const content of ['First task', 'Next task']) assert.equal((await binding.tool.execute({operation: 'prompt', session: 'baseline', content},
    {id: content, signal, port: port(signal).io})).isError, false)
  const original = await f.state.get('sessions', 'baseline')
  await f.resource.close()
  const next = f.open().sessionBinding
  assert.ok('tool' in next)
  await refused(next.tool.execute({operation: 'prompt', session: 'baseline', content: 'Do not replace the session'},
    {id: 'lost-connection', signal, port: port(signal).io}))
  assert.deepEqual(await f.state.get('sessions', 'baseline'), original)
  const trace = await f.trace()
  assert.equal(trace.filter(event => event.type === 'process').length, 1)
  assert.equal(trace.filter(event => event.type === 'new').length, 1)
  assert.equal(trace.filter(event => event.type === 'prompt').length, 2)
  assert.equal(trace.some(event => ['load', 'resume'].includes(event.type)), false)
})

test('State refusal before native ID retention never sends the prompt; candidate replacement never launches', linux, async t => {
  const f = await fixture(t), signal = new AbortController().signal, channel = port(signal)
  let writes = 0
  const resource = f.open({get: (...args) => f.state.get(...args), keys: (...args) => f.state.keys(...args), set: async (...args) => {
    if (++writes === 2) throw new Error('Controlled State admission failure')
    return f.state.set(...args)
  }})
  await assert.rejects(f.tool(resource).execute({text: 'Never dispatch'}, {id: 'refused', signal, port: channel.io}), /interrupted/)
  assert.equal((await f.trace()).filter(event => event.type === 'prompt').length, 0)
  assert.equal((await f.trace()).filter(event => event.type === 'new').length, 1)
  await writeFile(f.command, (await readFile(f.command, 'utf8')) + '\n// changed\n')
  const changed = await f.tool(f.resource).execute({text: 'Changed'}, {id: 'changed', signal, port: channel.io})
  assert.equal(changed.isError, true)
  assert.equal((changed.content as {error: {type: string}}).error.type, 'acp_setup_refused')
  assert.equal((await f.trace()).filter(event => event.type === 'process').length, 1)
})

test('a permission wait pauses the inactivity allowance and keeps its own question allowance', linux, async t => {
  const f = await fixture(t, {interaction: true, authentication: true, workspace: false, tools: false, attachments: false}), signal = new AbortController().signal
  const {seconds: _seconds, ...base} = f.configuration
  const config = readACPConfiguration({...base, timeouts: {setup: 5, work: 5, human: 15}})
  assert.equal(acpTimeout(config), 21600000, 'A phased use lives as long as it progresses, within its process lifetime')
  assert.throws(() => readACPConfiguration({...config, seconds: 10}))
  assert.throws(() => readACPConfiguration({...base, timeouts: {setup: 5, work: 3601, human: 15}}))
  const binding = f.open(f.state, config).sessionBinding
  assert.notEqual(binding.version, f.resource.sessionBinding.version)
  assert.ok('tool' in binding)
  let asked!: () => void
  const question = new Promise<void>(resolve => {asked = resolve})
  const channel = port(signal, content => {if ((content as {type: string}).type === 'acp.permission') asked()})
  const work = binding.tool.execute({operation: 'prompt', content: 'permission'}, {id: 'patient', signal, port: channel.io})
  void work.catch(() => {})
  await Promise.race([question, delay(10000).then(() => {throw new Error('The peer did not ask for permission')})])
  await delay(5500)
  const request = (channel.events.find(item => (item.content as {type: string}).type === 'acp.permission')!.content as {request: string}).request
  channel.send({type: 'acp.permission', request, option: 'no'})
  const result = await work
  assert.equal(result.isError, false)
  assert.equal((result.content as {text: string}).text, 'Permission: no')
  assert.equal((await f.trace()).filter(item => item.type === 'prompt').length, 1)
  assert.equal((await f.state.get('sessions', 'patient')).value && ((await f.state.get('sessions', 'patient')).value as {pending: string | null}).pending, null)
})

test('native inactivity cancels the original turn before its process wall allowance', {...linux, timeout: 15000}, async t => {
  const f = await fixture(t, {interaction: true, authentication: true, workspace: false, tools: false, attachments: false}), signal = new AbortController().signal
  const {seconds: _seconds, ...base} = f.configuration
  const binding = f.open(f.state, readACPConfiguration({...base, timeouts: {setup: 5, work: 5, human: 15}})).sessionBinding
  assert.ok('tool' in binding)
  const started = performance.now()
  const result = await binding.tool.execute({operation: 'prompt', content: 'hanging'}, {id: 'bounded', signal, port: port(signal).io})
  assert.equal(result.isError, false, 'The peer may confirm the original cooperative cancellation')
  assert.equal((result.content as {result: {stopReason: string}}).result.stopReason, 'cancelled')
  assert.ok(performance.now() - started >= 4800 && performance.now() - started < 12000)
  assert.equal((await f.trace()).filter(item => item.type === 'prompt').length, 1)
  assert.equal((await f.trace()).filter(item => item.type === 'cancel').length, 1)
  assert.equal(((await f.state.get('sessions', 'bounded')).value as {pending: string | null}).pending, null)
})

test('read-only setup refusal preserves a confirmed native session and permits a later explicit message', linux, async t => {
  const f = await fixture(t, {interaction: true, authentication: true, workspace: false, tools: false, attachments: false}), signal = new AbortController().signal, binding = f.resource.sessionBinding
  assert.ok('tool' in binding)
  const first = await binding.tool.execute({operation: 'prompt', content: 'First'}, {id: 'first', signal, port: port(signal).io})
  assert.equal(first.isError, false)
  const original = await f.state.get('sessions', 'first')
  await rename(f.home, f.home + '-unavailable')
  const refused = await binding.tool.execute({operation: 'prompt', session: 'first', content: 'Not sent'}, {id: 'refused', signal, port: port(signal).io})
  assert.equal(refused.isError, true)
  assert.equal((refused.content as {error: {type: string}}).error.type, 'acp_setup_refused')
  assert.deepEqual(await f.state.get('sessions', 'first'), original)
  await rename(f.home + '-unavailable', f.home)
  assert.equal((await f.trace()).filter(item => item.type === 'process').length, 1)
  const later = await binding.tool.execute({operation: 'prompt', session: 'first', content: 'Later explicit message'}, {id: 'later', signal, port: port(signal).io})
  assert.equal(later.isError, false)
  assert.deepEqual((await f.trace()).filter(item => item.type === 'prompt').map(item => item.text), ['First', 'Later explicit message'])
  assert.equal(new Set((await f.trace()).filter(item => item.type === 'prompt').map(item => item.native)).size, 1)
  await writeFile(f.command, (await readFile(f.command, 'utf8')) + '\n// changed\n')
  const beforeChange = await f.state.get('sessions', 'first')
  const changed = await binding.tool.execute({operation: 'prompt', session: 'first', content: 'Never send'}, {id: 'changed', signal, port: port(signal).io})
  assert.equal((changed.content as {error: {type: string}}).error.type, 'acp_setup_refused')
  assert.deepEqual(await f.state.get('sessions', 'first'), beforeChange)
  assert.equal((await f.trace()).filter(item => item.type === 'process').length, 1, 'Read-only refusals preserve the original live process')
})

test('native authentication refusal retains its boundary and protocol code without external messages or credentials', linux, async t => {
  const f = await fixture(t), signal = new AbortController().signal, channel = port(signal)
  await assert.rejects(f.tool(f.resource).execute({text: 'auth-required'}, {id: 'native-auth', signal, port: channel.io}), error => {
    const diagnostic = errorDiagnostic(error)
    assert.equal(diagnostic.cause?.code, -32000)
    assert.match(diagnostic.cause!.message, /native prompt: native sign-in required/)
    assert.doesNotMatch(JSON.stringify(diagnostic), /fixture-private|Native secret/)
    return true
  })
  await continued(f.tool(f.resource).execute({text: 'After sign-in', session: 'native-auth'}, {id: 'after-auth', signal, port: port(signal).io}))
  assert.deepEqual((await f.trace()).filter(event => event.type === 'prompt').map(event => event.text), ['auth-required', 'After sign-in'])
})

test('competing continuation cannot overlap the original native claim; cancellation does not replay', linux, async t => {
  const f = await fixture(t), signal = new AbortController().signal, first = port(signal)
  await f.tool(f.resource).execute({text: 'First'}, {id: 'first', signal, port: first.io})
  const controller = new AbortController(), channel = port(controller.signal)
  const running = f.tool(f.resource).execute({text: 'hanging', session: 'first'}, {id: 'active', signal: controller.signal, port: channel.io})
  void running.catch(() => {})
  for (let i = 0; i < 500 && !(await f.trace()).some(event => event.text === 'hanging'); i++) await delay(10)
  assert.ok((await f.trace()).some(event => event.text === 'hanging'))
  await refused(f.tool(f.open()).execute({text: 'Racing', session: 'first'}, {id: 'racer', signal, port: first.io}))
  controller.abort()
  const result = await running
  assert.equal((result.content as {result: {stopReason: string}}).result.stopReason, 'cancelled')
  assert.equal((await f.trace()).filter(event => event.type === 'prompt').length, 2)
  assert.equal((await f.trace()).filter(event => event.type === 'cancel').length, 1)
})

test('closing delegated input on cancellation still delivers the original native cancel before teardown', linux, async t => {
  const f = await fixture(t, {interaction: true, authentication: true, workspace: true, tools: true, attachments: false}), controller = new AbortController(), ready = Promise.withResolvers<void>()
  const channel = port(controller.signal, value => {
    const event = value as {native?: {update?: {content?: {text?: string}}}}
    if (event.native?.update?.content?.text === 'Waiting for cancel') ready.resolve()
  })
  const binding = f.resource.sessionBinding
  assert.ok('tool' in binding)
  const own = f.computer.own.bind(f.computer)
  t.mock.method(f.computer, 'own', async (...args: Parameters<typeof own>) => {
    const process = await own(...args), write = process.write.bind(process)
    process.write = async (text, end, signal) => {
      if (text.includes('"method":"session/cancel"')) await delay(50)
      return write(text, end, signal)
    }
    return process
  })
  const running = binding.tool.execute({operation:'prompt', content:'hanging', tools:[{
    name:'echo', description:'An unused offered tool', input:{type:'object',properties:{},additionalProperties:false},
  }]}, {id:'delegated-cancel',signal:controller.signal,port:channel.io})
  // Wait for the real peer observation within the operation's own deadline.
  // A launch failure must surface here, not masquerade as a five-second poll timeout.
  await Promise.race([ready.promise, running.then(() => {throw new Error('Native operation ended before the cancellation witness')})])
  assert.ok((await f.trace()).some(event=>event.text==='hanging'))
  controller.abort()
  await running.catch(() => {}) // Cancellation can leave admission unconfirmed.
  const trace=await f.trace()
  assert.equal(trace.filter(event=>event.type==='cancel').length,1)
  assert.equal(trace.filter(event=>event.type==='prompt').length,1)
})

test('scoped MCP launch diagnostics retain the failing stage and OS code without external text', linux, async t => {
  const f=await fixture(t, {interaction: true, authentication: true, workspace: true, tools: true, attachments: false}), signal=new AbortController().signal, binding=f.resource.sessionBinding
  assert.ok('tool' in binding)
  const own=f.computer.own.bind(f.computer)
  t.mock.method(f.computer,'own',async(...args:Parameters<typeof own>)=>{
    if(args[0].endsWith(':mcp:1'))throw Object.assign(new Error('private-external-body-and-credential'),{code:'ENOENT'})
    return own(...args)
  })
  const result = await binding.tool.execute({operation:'prompt',content:'Never dispatched',tools:[{
    name:'echo',description:'An unused offered tool',input:{type:'object',properties:{},additionalProperties:false},
  }]},{id:'mcp-launch-failure',signal,port:port(signal).io})
  assert.equal(result.isError, true)
  const error = (result.content as {error: {type: string; phase: string; code: string}}).error
  assert.equal(error.type, 'acp_setup_refused'); assert.equal(error.phase, 'launch scoped MCP process'); assert.equal(error.code, 'ENOENT')
  assert.ok(!JSON.stringify(result).includes('private-external'))
  assert.equal((await f.trace()).filter(event=>event.type==='prompt').length,0)
})

for (const contract of ['text predecessor', 'session predecessor', 'interactive', 'connected'] as const) test(`ACP ${contract} conversation uses actual Control, UI permission actions and retained Agents across restart`, linux, async t => {
  const f = await fixture(t, {interaction: ['interactive', 'connected'].includes(contract), authentication: contract === 'connected',
    workspace: false, tools: false, attachments: false}), code = new JavaScript(), runs: Promise<unknown>[] = []
  const permissions = [contract === 'text predecessor' ? 'acp.prompt' : 'acp.session', "machine.call.read", "machine.call.send", "machine.call.cancel", "machine.user.request", ...(['interactive','connected'].includes(contract) ? ["machine.ui.unpublish",...(contract==='connected' ? ["machine.user.terminal"] : [])] : [])]
  let store = new MemoryStore(), ui!: UIHost, resource!: ACPResource
  const open = () => compose(store, machine => {
    resource = f.open({get: (collection, key) => machine.state!.get('acp-' + collection, key),
      set: (collection, key, version, value, signal) => machine.state!.set('acp-' + collection, key, version, value, signal),
      keys: (collection, ...args) => machine.state!.keys('acp-' + collection, ...args)}, undefined, machine.retain.bind(machine))
    ui = new UIHost(machine, clock)
    return [resource.binding, resource.sessionBinding, ...new Communication(machine, clock, permissions).bindings, ...ui.bindings, ...sessionTools(machine, ui.sessionScope)]
  }, 4, {clock, load: compositionLoader(new ModelCatalog([]), permissions, code)})
  let machine = await open()
  t.after(async () => {await resource.close(); await machine.close(); await Promise.allSettled(runs); await ui.close(); await code.close()})
  const source = await readFile(new URL(contract === 'connected' ? './fixtures/acp-connected-conversation.md' : contract === 'interactive' ? './fixtures/acp-interactive-conversation.md' : contract === 'session predecessor' ? './fixtures/acp-session-conversation.md' : './fixtures/acp-text-conversation.md', import.meta.url), 'utf8')
  const bundle = packageBundle(buildComposition([{path: 'conversation.md', content: source}], 'conversation', [], permissions),
    {name: 'test/acp-conversation', version: '1'}, {conversation: {title: 'Harness', description: 'Controlled ACP conversation', entry: 'conversation'}})
  const root = await machine.prepare(bundle, permissions)
  await machine.selectInstallation('acp-conversation', 0, root)
  const limits = {calls: 256, steps: 2048, concurrency: 4, timeout: 60000}
  let agents = new Agents(machine, {limits}, clock)
  const agent = agents.list()[0]!, id = await agents.open(agent.id)
  const start = () => runs.push(machine.run(id).catch(error => {if (machine.available) throw error}))
  const waitFor = async (predicate: () => Promise<boolean>) => {
    for (let i = 0; i < 1000; i++) {
      if (await predicate()) return
      assert.equal(machine.inspect(id).outcome, null, JSON.stringify(machine.inspect(id).outcome))
      await delay(10)
    }
    assert.fail('ACP conversation did not reach the expected observation: ' + JSON.stringify(machine.inspect(id)))
  }
  const replies = async () => (await machine.read(id, 0, 100)).records.filter(record => record.direction === 'output'
    && (record.content as {type?: string}).type === 'response.completed')
  start()
  await machine.send(id, {id: 'one', content: 'First'})
  await waitFor(async () => (await replies()).length === 1 && machine.inspect(id).waitingInput)
  assert.match(JSON.stringify(await replies()), /Reply 1: First/)
  await machine.send(id, {id: 'approval', content: 'permission'})
  let publication: SurfaceReference | undefined
  await waitFor(async () => {
    const call = (await machine.details(id)).calls.find(call => call.target?.id === "machine.user.request" && call.outcome?.status === 'completed')
    publication = call?.outcome?.content as SurfaceReference | undefined
    return !!publication
  })
  const action = await ui.resource.send!({operation: 'act', machineId: machine.id, generation: machine.generation, source: publication!, action: 'answer',
    input: {status: 'answered', selected: ['choice_1'], text: ''}, requestId: 'decline-native-write'}, new AbortController().signal) as {executionId: string}
  assert.equal((await machine.run(action.executionId)).status, 'completed')
  await waitFor(async () => (await replies()).length === 2 && machine.inspect(id).waitingInput)
  assert.match(JSON.stringify(await replies()), /Permission: no/)
  await resource.close(); await machine.close(); await Promise.allSettled(runs); await ui.close()
  store = new MemoryStore(await Array.fromAsync(store.read()))
  machine = await open(); agents = new Agents(machine, {limits}, clock)
  assert.equal(await agents.open(agent.id), id)
  start()
  await machine.send(id, {id: 'three', content: 'Third'})
  await waitFor(async () => (await replies()).length === 3 && machine.inspect(id).waitingInput)
  assert.match(JSON.stringify(await replies()), /Reply 3: Third/)
  const prompts = (await f.trace()).filter(event => event.type === 'prompt')
  assert.deepEqual(prompts.map(event => event.text), ['First', 'permission', 'Third'])
  assert.equal(new Set(prompts.map(event => event.native)).size, 1)
  assert.equal((await agents.sessions()).items.length, 1)
  await writeFile(join(f.home, 'hold-rich'), '')
  await machine.send(id, {id: 'rich', content: 'rich'})
  await waitFor(async () => (await machine.read(id, 0, 100)).records.some(record => record.content === 'Live final'))
  assert.ok(!(await replies()).some(record => (record.content as {response: {content: string}}).response.content === 'Live final answer.'), 'Partial text is observable before native completion')
  await rm(join(f.home, 'hold-rich'))
  await waitFor(async () => machine.inspect(id).waitingInput && (await replies()).length === 5)
  const outputs = (await machine.read(id, 0, 100)).records.filter(record => record.direction === 'output')
  const reports = outputs.flatMap(record => {const report = readActivityReport(record.content); return report ? [report] : []})
  assert.equal(reports.length, 4)
  assert.equal(reports[2]!.title, 'Update example', 'Null native updates preserve preceding fields')
  assert.equal(reports[2]!.status, 'completed')
  assert.deepEqual(reports[2]!.changes, [{path: '/example.txt', before: 'before', after: 'after'}])
  assert.deepEqual(reports[3]!.steps, [{text: 'Review example', status: 'completed'}])
  assert.ok(!(await replies()).some(record => JSON.stringify(record.content).includes('Historical:')))
  assert.deepEqual((await replies()).slice(-2).map(record => (record.content as {response: {content: string}}).response.content), ['Before work.', 'Live final answer.'])
  await machine.send(id, {id: 'loss', content: 'loss'})
  await waitFor(async () => (await replies()).length === 7 && machine.inspect(id).waitingInput)
  assert.deepEqual((await replies()).slice(-2).map(record => (record.content as {response: {content: string}}).response.content),
    ['Partial before loss', 'The native turn could not be completed with confirmed continuity. See Activity for the original events. No prompt was retried.'])
  await machine.send(id, {id: 'never', content: 'Never replay'})
  await waitFor(async () => (await replies()).length === 8 && machine.inspect(id).waitingInput)
  assert.equal((await f.trace()).filter(event => event.type === 'prompt' && event.text === 'Never replay').length, 0)
  const inputs = new Set((await machine.read(id, 0, 100)).records.filter(record => record.direction === 'input').map(record => record.id))
  assert.ok((await replies()).every(record => !inputs.has((record.content as {response: {id: string}}).response.id)), 'Answers and user inputs must not share timeline keys')
})

test('retained ACP connections project commands on each admitted use and keep explicit empty replacements', linux, async t => {
  const f = await fixture(t, {interaction: true, authentication: true, workspace: true, tools: true, attachments: false}), binding = f.resource.sessionBinding, signal = new AbortController().signal
  assert.ok('tool' in binding)
  let session: string | undefined
  for (const [index, content] of ['First', 'Second', 'commands-empty', 'Third'].entries()) {
    const channel = port(signal)
    const result: ToolResult = await binding.tool.execute({operation: 'prompt', content, tools: [], ...(session ? {session} : {})},
      {id: 'commands-' + index, signal, port: channel.io})
      .catch(error => {t.diagnostic(JSON.stringify({index, error: errorDiagnostic(error)})); throw error})
    assert.equal(result.isError, false)
    session = (result.content as {session: string}).session
    const lists = channel.events.map(event => event.content as {native?: {update?: {sessionUpdate: string; availableCommands?: {name: string}[]}}})
      .filter(event => event.native?.update?.sessionUpdate === 'available_commands_update')
    assert.ok(lists.length, 'A reused connection must still describe its command list')
    assert.deepEqual(lists.at(-1)!.native!.update!.availableCommands!.map(command => command.name),
      index < 2 ? ['review', ...Array.from({length: 10}, (_, i) => 'extra-' + i)] : [])
  }
  assert.equal((await f.trace()).filter(event => event.type === 'process').length, 1, 'Command projection must not reopen the native process')
  assert.equal((await f.trace()).filter(event => event.type === 'prompt').length, 4, 'Command projection must not issue another prompt')
})
