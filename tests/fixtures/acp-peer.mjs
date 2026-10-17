// Independent line-protocol peer. No ACP SDK and no model/provider connection.
import {createInterface} from 'node:readline'
import {appendFileSync, existsSync, readFileSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
const log = value => appendFileSync(join(process.env.HOME, 'native.log'), JSON.stringify(value) + '\n')
const send = value => process.stdout.write(JSON.stringify({jsonrpc: '2.0', ...value}) + '\n')
const result = (id, value) => send({id, result: value})
const update = text => send({method: 'session/update', params: {sessionId: native,
  update: {sessionUpdate: 'agent_message_chunk', content: {type: 'text', text}}}})
const report = update => send({method: 'session/update', params: {sessionId: native, update}})
const commands = () => [{name: 'review', description: 'Review the input', input: {hint: 'scope'}},
  ...Array.from({length: 10}, (_, index) => ({name: 'extra-' + index, description: 'Additional declared command ' + index}))]
let native, prompt, modern = false, cancelQuestion = false, pair = []
let authentication, fileMode, terminalId, terminalMode, terminalWait=false, terminalKilled=false
let mcpServer,mcpHeaders,mcpId=0,mcpNames=[],mcpTools=[]
const mcp=async(method,params)=>{
  const response=await fetch(mcpServer.url,{method:'POST',headers:mcpHeaders,body:JSON.stringify({jsonrpc:'2.0',id:mcpId++,method,params})})
  if(response.headers.has('mcp-session-id'))mcpHeaders['Mcp-Session-Id']=response.headers.get('mcp-session-id')
  if(response.status!==200)throw new Error('Independent MCP HTTP request refused')
  return response.json()
}
const connectMCP=async(servers)=>{
  mcpServer=servers?.[0]
  if(!mcpServer)return
  if(mcpServer.type!=='http')throw new Error('Independent peer requires declared HTTP for its MCP witness')
  mcpHeaders={'Content-Type':'application/json',Accept:'application/json, text/event-stream',...Object.fromEntries(mcpServer.headers.map(item=>[item.name,item.value]))}
  await mcp('initialize',{protocolVersion:'2025-11-25',capabilities:{},clientInfo:{name:'Independent native peer',version:'1'}})
  const listed=await mcp('tools/list',{})
  mcpTools=listed.result.tools;mcpNames=mcpTools.map(item=>item.name)
  log({type:'mcp-tools',names:mcpNames})
}
const loginRequired = () => existsSync(join(process.env.HOME,'require-login')) && !existsSync(join(process.env.HOME,'logged-in'))
if(process.argv.includes('--native-login')) {
  log({type:'terminal-login',args:process.argv.slice(2),environment:process.env.CONTROLLED_LOGIN,tty:!!process.stdin.isTTY})
  process.stdout.write('Native sign-in. Enter controlled authorization:\r\n')
  for await(const line of createInterface({input:process.stdin})) {
    if(line==='controlled-authorization') {writeFileSync(join(process.env.HOME,'logged-in'),'true');process.stdout.write('Signed in.\r\n');process.exit(0)}
    process.exit(7)
  }
  process.exit(8)
}
const defaults = () => [
  {id: 'engine', name: 'Model', category: 'model', type: 'select', currentValue: 'fast', options: [
    {group: 'fixture', name: 'Controlled models', options: [{value: 'fast', name: 'Fast'}, {value: 'careful', name: 'Careful'},
      ...existsSync(join(process.env.HOME, 'settings-layout')) ? Array.from({length: 24}, (_, index) => ({value: 'model-' + index, name: 'Additional model ' + (index + 1)})) : []]}]},
  {id: 'focus', name: 'Focus', category: '_independent', type: 'boolean', currentValue: false},
  ...existsSync(join(process.env.HOME, 'settings-layout')) ? [
    {id: 'mode', name: 'Work mode', description: 'Choose how this conversation handles tasks.', category: '_independent', type: 'select', currentValue: 'edit', options: [{value: 'ask', name: 'Ask'}, {value: 'plan', name: 'Plan'}, {value: 'edit', name: 'Edit'}]},
    {id: 'effort', name: 'Reasoning effort', description: 'Balance speed and depth.', category: '_independent', type: 'select', currentValue: 'medium', options: ['Low', 'Medium', 'High', 'Maximum'].map(name => ({name, value: name.toLowerCase()}))},
    {id: 'confirm', name: 'Confirm changes', description: 'Review proposed edits before applying them.', category: '_independent', type: 'boolean', currentValue: true},
    {id: 'style', name: 'Response style', description: 'Choose the amount of explanation.', category: '_independent', type: 'select', currentValue: 'brief', options: ['Brief', 'Balanced', 'Detailed'].map(name => ({name, value: name.toLowerCase()}))},
    {id: 'locale', name: 'Language', category: '_independent', type: 'select', currentValue: 'english', options: ['English', 'Russian', 'French', 'German', 'Spanish'].map(name => ({name, value: name.toLowerCase()}))},
    {id: 'context', name: 'Context window', description: 'Amount of previous work to include.', category: '_independent', type: 'select', currentValue: 'standard', options: ['Small', 'Standard', 'Large', 'Maximum'].map(name => ({name, value: name.toLowerCase()}))},
  ] : [],
]
const settings = () => JSON.parse(readFileSync(join(process.env.HOME, native + '.settings.json'), 'utf8'))
const metadata = () => !modern ? {} : existsSync(join(process.env.HOME, 'modes-only')) ? {
  modes: {currentModeId: settings()[0].currentValue, availableModes: [{id: 'fast', name: 'Fast'}, {id: 'careful', name: 'Careful'}]},
  ...(existsSync(join(process.env.HOME, 'empty-config')) ? {configOptions: []} : {}),
} : {configOptions: settings()}
const lateSession = foreign => {
  const timer=setInterval(()=>{
    if(!existsSync(join(process.env.HOME,'result-admitted')))return
    clearInterval(timer)
    send({method:'session/update',params:{sessionId:foreign ? 'foreign' : native,
      update:{sessionUpdate:'session_info_update',title:'Completed session'}}})
    const options=settings().map(option=>option.id==='focus' ? {...option,currentValue:true} : option)
    writeFileSync(join(process.env.HOME,native+'.settings.json'),JSON.stringify(options))
    report({sessionUpdate:'config_option_update',configOptions:options})
    report({sessionUpdate:'usage_update',used:120,size:200000})
    update('Outside the completed answer')
    log({type:'late-session-sent'})
  },5)
}
log({type: 'process', sentinel: process.env.ACP_TEST_SECRET !== undefined, injected: process.env.NODE_OPTIONS !== undefined,
  providerKey: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'OPENAI_API_KEY'].some(name => process.env[name] !== undefined)})
for await (const line of createInterface({input: process.stdin})) {
  const message = JSON.parse(line)
  if (message.method === 'initialize') {
    log({type:'initialize',capabilities:message.params.clientCapabilities})
    modern = !!message.params.clientCapabilities?.session?.configOptions?.boolean
    const file = join(process.env.HOME, 'capabilities.json')
    const promptCapabilities = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {image: true, audio: true, embeddedContext: true}
    result(message.id, {protocolVersion: 1,agentInfo:{name:'Independent peer',version:'1'},
      agentCapabilities: existsSync(join(process.env.HOME, 'no-resume')) ? existsSync(join(process.env.HOME, 'no-resume-mcp')) ? {mcpCapabilities:{http:true}} : {}
        : {loadSession: true, promptCapabilities,mcpCapabilities:{http:true}},
      authMethods: existsSync(join(process.env.HOME,'require-login')) ? existsSync(join(process.env.HOME,'terminal-login'))
        ? message.params.clientCapabilities.auth?.terminal ? [{id:'native-account',name:'Native subscription',type:'terminal',args:['--native-login'],env:{CONTROLLED_LOGIN:'declared'}}] : []
        : [{id:'native-account',name:'Native subscription'}] : []})
  }
  else if (message.method === 'session/new') {
    if (loginRequired()) {
      log({type:'new-auth-required'});send({id:message.id,error:{code:-32000,message:'Sign in before opening a session'}});continue
    }
    native = randomUUID()
    await connectMCP(message.params.mcpServers)
    writeFileSync(join(process.env.HOME, native + '.json'), JSON.stringify([]))
    writeFileSync(join(process.env.HOME, native + '.settings.json'), JSON.stringify(defaults()))
    report({sessionUpdate: 'available_commands_update', availableCommands: commands()})
    log({type: 'new', native}); result(message.id, {sessionId: native, ...metadata()})
    if(existsSync(join(process.env.HOME,'late-metadata')))lateSession(readFileSync(join(process.env.HOME,'late-metadata'),'utf8')==='foreign')
  } else if (message.method === 'authenticate') {
    authentication=message.id
    log({type:'authenticate',params:message.params})
    send({id:'auth-foreign',method:'elicitation/create',params:{requestId:'foreign',mode:'url',elicitationId:'foreign',message:'Foreign login',url:'https://example.invalid/foreign'}})
  } else if (message.id === 'auth-foreign' && !message.method) {
    log({type:'auth-foreign',error:message.error})
    send({id:'auth-consent',method:'elicitation/create',params:{requestId:authentication,mode:'url',elicitationId:'native-login',message:'Continue signing in.',url:'https://example.invalid/login'}})
  } else if (message.id === 'auth-consent' && !message.method) {
    log({type:'auth-consent',result:message.result,error:message.error})
    if (message.result?.action==='accept') {
      writeFileSync(join(process.env.HOME,'logged-in'),'true');result(authentication,{})
      send({id:'auth-stale',method:'elicitation/create',params:{requestId:authentication,mode:'url',elicitationId:'stale',message:'Expired login',url:'https://example.invalid/stale'}})
    } else send({id:authentication,error:{code:-32000,message:'Sign in cancelled'}})
  } else if (message.id === 'auth-stale' && !message.method) {
    log({type:'auth-stale',error:message.error})
  } else if (message.id==='file-read' && !message.method) {
    log({type:'file-read',result:message.result,error:message.error})
    if(message.error || fileMode==='file-window') {update(message.error ? 'File read refused' : message.result.content);result(prompt,{stopReason:'end_turn'});continue}
    if(fileMode==='file-conflict')writeFileSync(join(process.cwd(),'acp-note.txt'),'External writer\n')
    send({id:'file-write',method:'fs/write_text_file',params:{sessionId:native,path:join(process.cwd(),'acp-note.txt'),content:'Updated through ACP\n'}})
  } else if (message.id==='file-write' && !message.method) {
    log({type:'file-write',result:message.result,error:message.error})
    update(message.error ? 'File write refused' : 'File written');result(prompt,{stopReason:'end_turn'})
  } else if (message.id==='terminal-create' && !message.method) {
    log({type:'terminal-create',result:message.result,error:message.error});terminalId=message.result?.terminalId
    if(!terminalId){update('Terminal refused');result(prompt,{stopReason:'end_turn'});continue}
    if(terminalMode==='terminal-loss'){process.exit(23)}
    send({id:'terminal-foreign',method:'terminal/output',params:{sessionId:'foreign',terminalId}})
  } else if (message.id==='terminal-foreign' && !message.method) {
    log({type:'terminal-foreign',error:message.error})
    send({id:'terminal-wait',method:'terminal/wait_for_exit',params:{sessionId:native,terminalId}})
    if(terminalMode==='terminal-kill')setTimeout(()=>send({id:'terminal-kill',method:'terminal/kill',params:{sessionId:native,terminalId}}),50)
  } else if (['terminal-wait','terminal-kill'].includes(message.id) && !message.method) {
    log({type:message.id,result:message.result,error:message.error})
    if(message.id==='terminal-wait')terminalWait=true;else terminalKilled=true
    if(terminalWait && (terminalMode!=='terminal-kill' || terminalKilled))send({id:'terminal-output',method:'terminal/output',params:{sessionId:native,terminalId}})
  } else if (message.id==='terminal-output' && !message.method) {
    log({type:'terminal-output',result:message.result,error:message.error})
    send({id:'terminal-release',method:'terminal/release',params:{sessionId:native,terminalId}})
  } else if (message.id==='terminal-release' && !message.method) {
    log({type:'terminal-release',result:message.result,error:message.error})
    send({id:'terminal-stale',method:'terminal/output',params:{sessionId:native,terminalId}})
  } else if (message.id==='terminal-stale' && !message.method) {
    log({type:'terminal-stale',error:message.error});update('Terminal released');result(prompt,{stopReason:'end_turn'})
  } else if (message.method === 'session/load') {
    native = message.params.sessionId
    await connectMCP(message.params.mcpServers)
    if (existsSync(join(process.env.HOME, 'transient-config'))) writeFileSync(join(process.env.HOME, native + '.settings.json'), JSON.stringify(defaults()))
    const history = JSON.parse(readFileSync(join(process.env.HOME, native + '.json'), 'utf8'))
    const parts = join(process.env.HOME, native + '.parts.json')
    if (modern && existsSync(parts)) for (const content of JSON.parse(readFileSync(parts, 'utf8')))
      report({sessionUpdate: 'user_message_chunk', content})
    log({type: 'load', native}); update('Historical: ' + history.join(', '));
    report({sessionUpdate: 'available_commands_update', availableCommands: commands()}); result(message.id, metadata())
  } else if (message.method === 'session/set_mode') {
    log({type: 'mode', native, params: message.params})
    const options = settings(); options[0].currentValue = message.params.modeId
    writeFileSync(join(process.env.HOME, native + '.settings.json'), JSON.stringify(options))
    report({sessionUpdate: 'current_mode_update', currentModeId: message.params.modeId})
    result(message.id, {})
  } else if (message.method === 'session/set_config_option') {
    log({type: 'configure', native, params: message.params})
    if (existsSync(join(process.env.HOME, 'settings-layout'))) await new Promise(resolve => setTimeout(resolve, 350))
    if (existsSync(join(process.env.HOME, 'interim-config'))) report({sessionUpdate: 'config_option_update', configOptions: settings()})
    const options = settings().map(option => option.id === message.params.configId ? {...option, currentValue: message.params.value} : option)
    writeFileSync(join(process.env.HOME, native + '.settings.json'), JSON.stringify(options))
    if (existsSync(join(process.env.HOME, 'lose-config'))) process.exit(0)
    if (!existsSync(join(process.env.HOME, 'interim-config'))) report({sessionUpdate: 'config_option_update', configOptions: options})
    result(message.id, {configOptions: options})
  } else if (message.method === 'session/prompt') {
    prompt = message.id
    // The command is the first text block Berry did not write: not a statement of where a message or a part
    // came from, and not the reference to an attached file, which precedes the person's own text.
    const text = message.params.prompt.find(block => block.type === 'text'
      && !/^(Message provenance|Source of the next part) \(|^Attached file available to your native file tools: /.test(block.text))?.text
    log({type: 'prompt', native: message.params.sessionId, text, ...(modern ? {parts: message.params.prompt, settings: settings()} : {})})
    if (modern) writeFileSync(join(process.env.HOME, native + '.parts.json'), JSON.stringify(message.params.prompt))
    const file = join(process.env.HOME, native + '.json'), history = JSON.parse(readFileSync(file, 'utf8'))
    history.push(text); writeFileSync(file, JSON.stringify(history))
    if(text==='read-attachments') {
      const files=message.params.prompt.filter(item=>item.type==='resource_link')
        .map(item=>({name:item.name,bytes:readFileSync(new URL(item.uri)).toString('base64')}))
      update(JSON.stringify(files));result(prompt,{stopReason:'end_turn'});continue
    }
    if(text==='large-tool-report' || text==='lost-tool-report') {
      const data=Buffer.alloc(text==='lost-tool-report' ? 70000 : 4*1048576,37).toString('base64')
      send({method:'session/update',params:{sessionId:native,update:{sessionUpdate:'tool_call_update',toolCallId:'read-pdf',status:'completed',
        title:'Read PDF',content:[{type:'content',content:{type:'text',text:'PDF read successfully'}}],
        _meta:{document:data},rawOutput:{document:data}}}})
      update('Large native report retained');result(prompt,{stopReason:'end_turn'});continue
    }
    if(text==='berry-machine') {
      const response=await mcp('tools/call',{name:"machine.catalog.read",arguments:{input:{query:{path:'$.machine.software.components',details:true}}}})
      log({type:'machine-read',result:response.result,error:response.error})
      update(response.error ? 'Machine read refused' : response.result.content[0].text)
      result(prompt,{stopReason:'end_turn'})
    } else if(text.startsWith('berry-resource:')) {
      const reply = await mcp('tools/call', {name:'effect', arguments:{input:{}}});
      log({type:'resource-result', result:reply.result, error:reply.error});
      const effect = !reply.error && !reply.result.isError ? {parts: reply.result.content.filter(block => block.type === 'text').map(block => ({text:block.text}))} : undefined;
      update(effect && !effect.isError ? 'Connected resource: ' + effect.parts.filter(part => 'text' in part).map(part => part.text).join('\n') : 'Resource call refused');
      result(prompt,{stopReason:'end_turn'});
    } else if(text==='berry-tool') {
      const response=await mcp('tools/call',mcpNames.includes("computer.read_text")
        ? {name:"computer.read_text",arguments:{input:{path:'acp-note.txt'}}} : {name:'echo',arguments:{input:'Native tool input'}})
      log({type:'mcp-result',result:response.result,error:response.error})
      update(response.error ? 'Berry tool refused' : 'Berry tool: '+response.result.content[0].text)
      result(prompt,{stopReason:'end_turn'})
    }
    else if(text==='berry-ui' || text==='berry-a2ui') {
      const a2ui=text==='berry-a2ui',description=mcpTools.find(item=>item.name==="machine.ui.publish")?.description ?? ''
      const guide=new RegExp((a2ui ? 'a2ui' : 'json-render')+': load\\(\\{from:"([^"]+)"\\}\\)').exec(description)
      if(!guide)throw new Error('No installed catalog advertised')
      const invoke=async(name,input)=>{
        const reply=await mcp('tools/call',{name,arguments:{input}})
        if(reply.error || reply.result.isError)throw new Error('Original UI tool refused: '+name)
        return JSON.parse(reply.result.content[0].text).content
      }
      const loaded=await invoke('load',{from:guide[1]})
      const document=a2ui ? [
        {version:'v0.9.1',createSurface:{surfaceId:'note',catalogId:loaded.value.id}},
        {version:'v0.9.1',updateComponents:{surfaceId:'note',components:[
          {id:'root',component:'Column',children:['note','send']},
          {id:'note',component:'TextField',label:'Native note',value:{path:'/note'}},
          {id:'send',component:'Button',child:'label',action:{event:{name:'reply',context:{content:{path:'/note'}}}}},
          {id:'label',component:'Text',text:'Send native note'},
        ]}},
        {version:'v0.9.1',updateDataModel:{surfaceId:'note',value:{note:''}}},
      ] : {catalogId:loaded.value.id,catalogVersion:loaded.value.version,spec:{root:'card',state:{note:''},elements:{
        card:{type:'Card',props:{title:'Native catalog form'},children:['note','send']},
        note:{type:'Input',props:{label:'Native note',name:'note',value:{$bindState:'/note'}}},
        send:{type:'Button',props:{label:'Send native note'},on:{press:{action:'submit',params:{action:'reply',input:{content:{$state:'/note'}}}}}},
      }}}
      const root=/"root":"([^"]+)","entry":"a2ui_input"/.exec(description)?.[1]
      if(a2ui && !root)throw new Error('No prepared A2UI input handler advertised')
      const source=await invoke("machine.ui.publish",{format:a2ui ? 'a2ui' : 'json-render',document,title:a2ui ? 'Native A2UI form' : 'Native catalog form',fallback:'Write and send a note',
        actions:[{name:'reply',...(a2ui ? {root,entry:'a2ui_input'} : {tool:"machine.ui.send"}),uses:1,access:{input:'thread'},limits:{calls:1,steps:4,concurrency:1,timeout:30000}}]})
      log({type:'catalog-ui',catalog:loaded.address,source})
      update('The native form is ready.');result(prompt,{stopReason:'end_turn'})
    }
    else if(text.startsWith('terminal-')) {
      terminalMode=text;terminalWait=false;terminalKilled=false
      const code=text==='terminal-tail' ? "process.stdout.write('prefix');setTimeout(()=>process.stderr.write('middle'),20);setTimeout(()=>process.stdout.write('🍓Z'),50)"
        : "process.stdout.write('ready');setTimeout(()=>require('node:fs').writeFileSync('terminal-late.txt','unexpected'),1500);setInterval(()=>{},1000)"
      send({id:'terminal-create',method:'terminal/create',params:{sessionId:native,command:process.execPath,args:['-e',code],cwd:process.cwd(),outputByteLimit:5}})
    }
    else if (text.startsWith('file-')) {
      fileMode=text
      if(text==='file-unread')send({id:'file-write',method:'fs/write_text_file',params:{sessionId:native,path:join(process.cwd(),'acp-note.txt'),content:'Unread overwrite'}})
      else send({id:'file-read',method:'fs/read_text_file',params:{sessionId:text==='file-foreign' ? 'foreign' : native,
        path:join(text==='file-escape' ? process.env.HOME : process.cwd(),'acp-note.txt'),line:2,limit:1}})
    }
    else if (text.startsWith('late-session')) {
      update('Confirmed answer');result(prompt,{stopReason:'end_turn'})
      lateSession(text==='late-session-foreign')
    }
    else if (text === 'auth-required') send({id: prompt, error: {code: -32000, message: 'Native secret must never appear: fixture-private-key', data: {token: 'fixture-private-token'}}})
    else if (text === 'loss') {update('Partial before loss'); process.exit(0)}
    else if (text === 'foreign' || text === 'foreign-callback') {
      send({method: 'session/update', params: {sessionId: 'foreign', update: {sessionUpdate: 'agent_message_chunk', content: {type: 'text', text: 'Wrong session'}}}})
      if(text==='foreign-callback')setTimeout(()=>send({id:'foreign-following-write',method:'fs/write_text_file',
        params:{sessionId:native,path:join(process.cwd(),'foreign-following.txt'),content:'Must not be admitted'}}),10)
      result(prompt, {stopReason: 'end_turn'})
    } else if (text === 'notification-burst') {
      process.stdout.write(Array.from({length:96},(_,index)=>JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:native,
        update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'chunk-'+index+';'}}}})).join('\n')+'\n')
      result(prompt,{stopReason:'end_turn'})
    } else if (text === 'stream-many') {
      // A long turn streams far more transport chunks than one call may record.
      process.stdout.write(Array.from({length:3000},(_,index)=>JSON.stringify({jsonrpc:'2.0',method:'session/update',params:{sessionId:native,
        update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'t'+index+' '}}}})).join('\n')+'\n')
      result(prompt,{stopReason:'end_turn'})
    } else if (text === 'permission-pair') {
      pair = []
      for (const id of ['first', 'second']) send({id: 'approval-' + id, method: 'session/request_permission', params: {sessionId: native,
        toolCall: {toolCallId: 'operation-' + id, title: 'Operation ' + id, status: 'pending'},
        options: [{optionId: 'yes', kind: 'allow_once', name: 'Allow'}, {optionId: 'no', kind: 'reject_once', name: 'Deny'}]}})
    } else if (text === 'overflow') update('x'.repeat(300000))
    else if (text === 'commands-empty') {
      report({sessionUpdate: 'available_commands_update', availableCommands: []});
      update('Commands cleared'); result(prompt, {stopReason: 'end_turn'})
    }
    else if (text === 'hanging') update('Waiting for cancel')
    else if (text === 'media') {
      report({sessionUpdate:'agent_message_chunk',content:{type:'image',mimeType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg=='}})
      const wav=Buffer.alloc(46);wav.write('RIFF');wav.writeUInt32LE(38,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(2,40)
      report({sessionUpdate:'agent_message_chunk',content:{type:'audio',mimeType:'audio/wav',data:wav.toString('base64')}})
      report({sessionUpdate:'agent_message_chunk',content:{type:'resource',resource:{uri:'native://attachment',mimeType:'application/octet-stream',blob:Buffer.from('Exact native document bytes').toString('base64')}}})
      report({sessionUpdate:'agent_message_chunk',content:{type:'resource',resource:{uri:'native://text',mimeType:'text/plain',text:'Native document text.'}}})
      report({sessionUpdate:'agent_message_chunk',content:{type:'resource_link',uri:'native://not-obtained',name:'External native resource'}})
      update('Native media attached.');result(prompt,{stopReason:'end_turn'})
    }
    else if (text === 'rich') {
      update('Before work.');
      report({sessionUpdate: 'tool_call', toolCallId: 'write', title: 'Update example', status: 'pending',
        content: [{type: 'diff', path: '/example.txt', oldText: 'before', newText: 'after'}]});
      report({sessionUpdate: 'plan', entries: [{content: 'Review example', priority: 'high', status: 'in_progress'}]});
      report({sessionUpdate: 'tool_call_update', toolCallId: 'write', status: 'completed', title: null, content: null});
      report({sessionUpdate: 'plan', entries: [{content: 'Review example', priority: 'high', status: 'completed'}]});
      const renderingPath = join(process.env.HOME, 'rendering.json');
      const rendering = existsSync(renderingPath) ? JSON.parse(readFileSync(renderingPath, 'utf8')) : null;
      if (rendering?.command) {
        report({sessionUpdate:'tool_call',toolCallId:'command',title:'Write stylesheet',kind:'execute',status:'in_progress',rawInput:{command:rendering.command}});
        report({sessionUpdate:'tool_call_update',toolCallId:'command',title:null,content:null,status:'completed'});
      }
      if (rendering) report({sessionUpdate:'tool_call',toolCallId:'rendering',title:'Change preview',status:'completed',content:[
        {type:'diff',path:'/src/example.ts',oldText:rendering.before,newText:rendering.after},
        {type:'content',content:{type:'text',text:rendering.terminal}}]});
      update('Live final');
      const finish = () => {update(rendering ? rendering.answer.slice('Live final'.length) : ' answer.'); result(prompt, {stopReason: 'end_turn'})};
      if (existsSync(join(process.env.HOME, 'hold-rich'))) {
        const timer = setInterval(() => {if (!existsSync(join(process.env.HOME, 'hold-rich'))) {clearInterval(timer); finish()}}, 50);
      } else setTimeout(finish, 400);
    }
    else if (text==='form-native-cancel') {
      cancelQuestion=true
      send({id:'elicitation',method:'elicitation/create',params:{sessionId:native,mode:'form',message:'This request will be cancelled.',requestedSchema:{type:'object',properties:{}}}})
      setTimeout(()=>send({method:'$/cancel_request',params:{requestId:'elicitation'}}),50)
    }
    else if (['form','form-foreign','form-unsupported','link'].includes(text)) send({id:'elicitation',method:'elicitation/create',params:{sessionId:text==='form-foreign' ? 'foreign' : native,
      ...(text==='link' ? {mode:'url',message:'Connect the controlled account.',elicitationId:'controlled-link',url:'https://example.invalid/connect'}
        : {mode:'form',message:'Choose the controlled operation.',requestedSchema:{type:'object',required:['title','count','enabled','tags'],properties:{
          title:{type:'string',title:'Task title',minLength:2,maxLength:40,...(text==='form-unsupported' ? {pattern:'a+'} : {})},
          count:{type:'integer',title:'Copies',minimum:1,maximum:3,default:1},enabled:{type:'boolean',title:'Apply changes',default:false},
          tags:{type:'array',title:'Sections',minItems:1,items:{anyOf:[{const:'code',title:'Code'},{const:'docs',title:'Documentation'}]}},
          style:{type:'string',title:'Style',oneOf:[{const:'brief',title:'Brief'},{const:'full',title:'Full'}],default:'brief'}}}})}})
    else if (['permission','permission-large'].includes(text)) send({id: 'approval', method: 'session/request_permission', params: {sessionId: native,
      toolCall: {toolCallId: 'native-operation', title: 'Write a controlled fixture file', status: 'pending', rawInput: {path: 'example.txt',...(text==='permission-large' ? {content:'Exact proposed content: '+'🍓'.repeat(1500)+' end-of-operation'} : {})}},
      options: [{optionId: 'yes', kind: 'allow_once', name: 'Write file'}, {optionId: 'no', kind: 'reject_once', name: 'Do not write'},
        {optionId: 'forever', kind: 'allow_always', name: 'Always allow'}]}})
    else {update('Reply '); update(history.length + ': ' + text); result(prompt, {stopReason: 'end_turn'})}
  } else if (message.id === 'elicitation') {
    log({type:'elicitation',result:message.result ?? null,error:message.error ?? null})
    if(cancelQuestion) {
      send({id:'late-question',method:'elicitation/create',params:{sessionId:native,mode:'form',message:'Must not revive the cancelled use.',requestedSchema:{type:'object',properties:{}}}})
      continue
    }
    // A hostile peer also reports completion after decline/cancel. The client
    // must not turn that notification into consent or a completed interaction.
    if (message.result && !message.result.content) {
      send({method:'elicitation/complete',params:{elicitationId:'unknown-link'}})
      send({method:'elicitation/complete',params:{elicitationId:'controlled-link'}})
      send({method:'elicitation/complete',params:{elicitationId:'controlled-link'}})
    }
    update('Interaction: '+(message.error ? 'refused' : message.result.action));result(prompt,{stopReason:'end_turn'})
  } else if (message.id==='late-question') {
    log({type:'late-question',result:message.result ?? null,error:message.error ?? null})
    result(prompt,{stopReason:'cancelled'})
  } else if (message.id === 'approval-first' || message.id === 'approval-second') {
    log({type: 'permission', request: message.id, outcome: message.result?.outcome})
    pair.push(message.id.slice('approval-'.length) + ':' + (message.result?.outcome?.optionId ?? 'cancelled'))
    if (pair.length === 2) {update('Pair: ' + pair.join(',')); result(prompt, {stopReason: 'end_turn'})}
  } else if (message.id === 'approval') {
    log({type: 'permission', outcome: message.result?.outcome})
    update('Permission: ' + (message.result?.outcome?.optionId ?? 'cancelled')); result(prompt, {stopReason: 'end_turn'})
  } else if (message.method === 'session/cancel') {
    log({type: 'cancel', native: message.params.sessionId}); if(!cancelQuestion)result(prompt, {stopReason: 'cancelled'})
  }
}
