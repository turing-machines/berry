import {createServer} from 'node:http'
import {randomBytes,randomUUID,timingSafeEqual} from 'node:crypto'
import {Server} from '@modelcontextprotocol/sdk/server/index.js'
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import {ListToolsRequestSchema,CallToolRequestSchema,CallToolResultSchema,McpError,ErrorCode} from '@modelcontextprotocol/sdk/types.js'
import {validateDefinition,validateValue,type ToolDefinition} from '../../machine/control/tool-definition.ts'
import type {Outcome} from '../../machine/control/call.ts'
import {isObject,hasKeys} from '../../utils/object.ts'

// Runs under Computer on the original native host. This owner carries a private
// transport only. It has no machine token, Tool implementation or dispatch API.
const maxBytes=262144
const server=new Server({name:'Berry scoped tools',version:'1'},{capabilities:{tools:{}}})
if(process.argv.includes('--stdio-client')){
  const url=new URL(process.env.BERRY_SCOPED_MCP_URL!),token=process.env.BERRY_SCOPED_MCP_TOKEN!
  if(url.protocol!=='http:' || url.hostname!=='127.0.0.1' || url.pathname!=='/mcp' || !/^[a-f0-9]{64}$/.test(token))throw new Error('Invalid scoped MCP transport')
  delete process.env.BERRY_SCOPED_MCP_URL;delete process.env.BERRY_SCOPED_MCP_TOKEN
  const client=new Client({name:'Berry native stdio',version:'1'})
  const transport=new StreamableHTTPClientTransport(url,{fetch:(url,init)=>{
    const headers=new Headers(init?.headers);headers.set('Authorization','Bearer '+token);return fetch(url,{...init,headers})
  },
    reconnectionOptions:{maxRetries:0,initialReconnectionDelay:1000,maxReconnectionDelay:1000,reconnectionDelayGrowFactor:1}})
  await client.connect(transport)
  server.setRequestHandler(ListToolsRequestSchema,()=>client.listTools())
  server.setRequestHandler(CallToolRequestSchema,(request,extra)=>client.callTool(request.params,CallToolResultSchema,{signal:extra.signal}))
  await server.connect(new StdioServerTransport())
  process.stdin.once('end',()=>{void client.close();void server.close()})
} else {
  const token=randomBytes(32).toString('hex'),pending=new Map<string,{resolve(value:Outcome):void;reject(error:Error):void}>(),seen=new Set<string>()
  let definitions:ReadonlyMap<string,ToolDefinition>|undefined,sequence=0,buffer='',writing=Promise.resolve(),queued=0,requests=0
  const send=(value:unknown)=>{
    const line=JSON.stringify(value)+'\n',bytes=Buffer.byteLength(line)
    if(bytes>maxBytes || queued+bytes>1048576)throw new Error('Scoped MCP output allowance exceeded')
    queued+=bytes
    const work=writing.then(()=>new Promise<void>((resolve,reject)=>process.stdout.write(line,error=>error ? reject(error) : resolve()))).finally(()=>{queued-=bytes})
    writing=work;return work
  }
  const transport=new StreamableHTTPServerTransport({sessionIdGenerator:randomUUID,enableJsonResponse:true})
  const http=createServer(async(req,res)=>{
    const authorization=req.headers.authorization ?? '',expected='Bearer '+token
    if(req.headers.host!==`127.0.0.1:${(http.address() as {port:number}).port}` || req.headers.origin
      || Buffer.byteLength(authorization)!==Buffer.byteLength(expected) || !timingSafeEqual(Buffer.from(authorization),Buffer.from(expected))){res.writeHead(401).end();return}
    if(req.url!=='/mcp' || !['POST','GET'].includes(req.method ?? '') || !definitions){res.writeHead(404).end();return}
    if(++requests>256){res.writeHead(429).end();return}
    try {
      let body:unknown
      if(req.method==='POST'){
        let bytes=0;const chunks:Buffer[]=[]
        for await(const chunk of req){bytes+=chunk.length;if(bytes>maxBytes){res.writeHead(413).end();return}chunks.push(chunk)}
        body=JSON.parse(Buffer.concat(chunks).toString('utf8'))
      }
      await transport.handleRequest(req,res,body)
    } catch {if(!res.headersSent)res.writeHead(400);res.end()}
  })
  http.maxConnections=8;http.headersTimeout=10000;http.requestTimeout=30000
  server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[...definitions!.values()].map(definition=>({name:definition.name,
    description:definition.description,...(definition.title ? {title:definition.title} : {}),
    inputSchema:{type:'object',properties:{input:definition.input ?? {}},...(definition.input ? {required:['input']} : {}),additionalProperties:false}}))}))
  server.setRequestHandler(CallToolRequestSchema,async(request,extra)=>{
    const definition=definitions?.get(request.params.name),args=request.params.arguments ?? {},key=JSON.stringify(extra.requestId)
    if(!definition || !isObject(args) || !hasKeys(args,[],['input']) || pending.size>=4 || sequence>=64 || seen.has(key))
      throw new McpError(ErrorCode.InvalidParams,'Tool is unavailable, request was already observed, or allowance was exceeded')
    try{if(definition.input)validateValue(args.input,definition.input)}catch{throw new McpError(ErrorCode.InvalidParams,'Input does not match the captured Tool definition')}
    seen.add(key)
    const id=String(++sequence)
    let resolve!:(value:Outcome)=>void,reject!:(error:Error)=>void
    const result=new Promise<Outcome>((ok,fail)=>{resolve=ok;reject=fail});void result.catch(()=>{})
    pending.set(id,{resolve,reject})
    const cancel=()=>{void send({type:'cancel',id}).catch(()=>process.exit(1))}
    try {
      await send({type:'call',id,request:extra.requestId,name:definition.name,...(Object.hasOwn(args,'input') ? {args:args.input} : {})})
      extra.signal.addEventListener('abort',cancel,{once:true});if(extra.signal.aborted)cancel()
      const outcome=await result
      return {isError:outcome.status!=='completed',content:[{type:'text',text:JSON.stringify(outcome)}]}
    } finally {extra.signal.removeEventListener('abort',cancel);pending.delete(id)}
  })
  const accept=async(value:unknown)=>{
    if(!definitions){
      if(!isObject(value) || !hasKeys(value,['type','tools']) || value.type!=='configure' || !Array.isArray(value.tools) || !value.tools.length || value.tools.length>32)throw new Error('Invalid scoped Tool catalog')
      for(const item of value.tools)validateDefinition(item as ToolDefinition)
      definitions=new Map((value.tools as ToolDefinition[]).map(item=>[item.name,item]))
      if(definitions.size!==value.tools.length)throw new Error('Duplicate scoped Tool name')
      await server.connect(transport)
      await new Promise<void>((resolve,reject)=>{http.once('error',reject);http.listen(0,'127.0.0.1',resolve)})
      await send({type:'ready',url:`http://127.0.0.1:${(http.address() as {port:number}).port}/mcp`,token});return
    }
    if(!isObject(value) || !hasKeys(value,['type','id','outcome']) || value.type!=='result' || typeof value.id!=='string'
      || !isObject(value.outcome) || !hasKeys(value.outcome,['status','content']) || !['completed','failed','cancelled','deadline','unknown'].includes(String(value.outcome.status)))throw new Error('Invalid scoped Tool outcome')
    const call=pending.get(value.id)
    if(!call)throw new Error('Scoped Tool result has no original pending request')
    pending.delete(value.id);call.resolve(value.outcome as Outcome)
  }
  let reading=Promise.resolve()
  process.stdin.setEncoding('utf8')
  process.stdin.on('data',(text:string)=>{
    buffer+=text
    if(Buffer.byteLength(buffer)>1048576)process.exit(1)
    for(;;){const end=buffer.indexOf('\n');if(end<0)break;const line=buffer.slice(0,end);buffer=buffer.slice(end+1)
      if(Buffer.byteLength(line)>maxBytes)process.exit(1)
      reading=reading.then(()=>accept(JSON.parse(line)));void reading.catch(()=>process.exit(1))
    }
  })
  process.stdin.once('end',()=>{
    for(const call of pending.values())call.reject(new Error('Original MCP owner closed'))
    void server.close();http.closeAllConnections();http.close()
  })
}
