import type {ProcessHandle} from '../../machine/computer.ts'
import type {ToolDefinition} from '../../machine/control/tool-definition.ts'
import {validateDefinition,validateValue} from '../../machine/control/tool-definition.ts'
import type {Json} from '../../machine/memory/value.ts'
import {immutable} from '../../machine/memory/value.ts'
import {isObject,hasKeys} from '../../utils/object.ts'

export function delegatedTools(value:unknown):readonly ToolDefinition[]{
  if(!Array.isArray(value) || value.length>1024 || Buffer.byteLength(JSON.stringify(value))>1048576)throw new Error('Scoped MCP requires at most 1024 captured definitions within 1 MiB')
  value.forEach(validateDefinition)
  if(new Set(value.map(item=>item.name)).size!==value.length)throw new Error('Scoped MCP names must be distinct')
  return immutable(value)
}

// One original native use's private MCP transport and pending protocol requests.
// Definitions describe the parent's captured calls; only that parent and Control
// may execute them. No implementation, binding lookup or machine token is here.
export class ACPToolBridge {
  readonly #process:ProcessHandle
  readonly #tools:ReadonlyMap<string,ToolDefinition>
  #active:()=>boolean
  #emit:(value:Json)=>Promise<void>
  #fail:()=>void
  readonly #lifetime=new AbortController()
  readonly #pending=new Map<string,{name:string;cancelled:boolean}>()
  readonly #seen=new Set<string>()
  readonly ready:Promise<Readonly<{url:string;token:string}>>
  readonly #resolve:(value:{url:string;token:string})=>void
  readonly #reject:(error:Error)=>void
  readonly #reading:Promise<void>
  #ready=false
  #writes=Promise.resolve()
  #closing:Promise<void>|undefined
  constructor(process:ProcessHandle,tools:readonly ToolDefinition[],active:()=>boolean,emit:(value:Json)=>Promise<void>,fail:()=>void){
    this.#process=process;this.#tools=new Map(tools.map(item=>[item.name,item]));this.#active=active;this.#emit=emit;this.#fail=fail
    let resolve!:(value:{url:string;token:string})=>void,reject!:(error:Error)=>void
    this.ready=new Promise((ok,no)=>{resolve=ok;reject=no});this.#resolve=resolve;this.#reject=reject
    void this.ready.catch(()=>{})
    this.#reading=this.#read();void this.#reading.catch(()=>{})
    void this.#write({type:'configure',tools} as Json).catch(()=>this.#failed())
  }
  get pending(){return this.#pending.size>0}
  get used(){return this.#seen.size>0}
  bind(active:()=>boolean,emit:(value:Json)=>Promise<void>,fail:()=>void):void {
    // The captured helper has one finite call allowance. An unused endpoint
    // can accompany warm native turns; a used one must finish with its use.
    if(this.used || this.pending || this.#closing)throw new Error('Scoped MCP connection requires a fresh native use')
    this.#active=active;this.#emit=emit;this.#fail=fail
  }
  #failed(){this.#reject(new Error('Original scoped MCP transport is unconfirmed'));this.#fail()}
  async #read(){
    let cursor=0,buffer='',bytes=0,lines=0
    try {
      for(;;){
        const page=await this.#process.observe(cursor,500,this.#lifetime.signal);cursor=page.cursor
        if(page.truncated || page.timedOut || page.reason)throw new Error('Incomplete MCP transport')
        bytes+=Buffer.byteLength(page.stdout)+Buffer.byteLength(page.stderr)
        buffer+=page.stdout
        if(bytes>8*1048576 || Buffer.byteLength(buffer)>2097152)throw new Error('MCP transport allowance exceeded')
        for(;;){const end=buffer.indexOf('\n');if(end<0)break;const line=buffer.slice(0,end);buffer=buffer.slice(end+1)
          if(++lines>130 || Buffer.byteLength(line)>2097152)throw new Error('MCP frame allowance exceeded')
          await this.#event(JSON.parse(line))
        }
        await this.#process.discard(cursor)
        if(page.state==='exited' && !page.more){if(!this.#closing)throw new Error('MCP transport ended');return}
      }
    } catch {if(!this.#closing)this.#failed()}
  }
  async #event(value:unknown){
    if(!this.#ready){
      if(!isObject(value) || !hasKeys(value,['type','url','token']) || value.type!=='ready' || typeof value.url!=='string'
        || !/^http:\/\/127\.0\.0\.1:[0-9]{1,5}\/mcp$/.test(value.url) || typeof value.token!=='string' || !/^[a-f0-9]{64}$/.test(value.token))throw new Error('Invalid scoped MCP readiness')
      this.#ready=true;this.#resolve({url:value.url,token:value.token});return
    }
    if(!isObject(value) || typeof value.id!=='string' || !/^[1-9][0-9]?$/.test(value.id))throw new Error('Invalid scoped MCP proposal')
    if(value.type==='cancel' && hasKeys(value,['type','id'])){
      const original=this.#pending.get(value.id)
      if(!original || original.cancelled)return
      original.cancelled=true;await this.#emit({type:'acp.tool_cancel',request:value.id});return
    }
    if(value.type!=='call' || !hasKeys(value,['type','id','request','name'],['args']) || typeof value.name!=='string'
      || !(typeof value.request==='number' && Number.isSafeInteger(value.request) || typeof value.request==='string' && value.request.length<=256)
      || !this.#active() || this.#pending.size>=4 || this.#seen.has(value.id))throw new Error('MCP proposal is outside its original active use')
    const tool=this.#tools.get(value.name)
    if(!tool)throw new Error('MCP proposal names an undeclared Tool')
    if(tool.input)validateValue(value.args,tool.input)
    this.#seen.add(value.id);this.#pending.set(value.id,{name:value.name,cancelled:false})
    await this.#emit({type:'acp.tool_request',request:value.id,nativeRequest:value.request,name:value.name,...(Object.hasOwn(value,'args') ? {args:immutable(value.args) as Json} : {})})
  }
  async answer(value:unknown){
    if(this.#closing || !isObject(value) || !hasKeys(value,['type','request','call','outcome']) || value.type!=='acp.tool_result'
      || typeof value.request!=='string' || !this.#pending.has(value.request) || !(value.call===null || typeof value.call==='string' && value.call.length<=512)
      || !isObject(value.outcome) || !hasKeys(value.outcome,['status','content']) || !['completed','failed','cancelled','deadline','unknown'].includes(String(value.outcome.status))
      || value.call===null && value.outcome.status!=='failed' || Buffer.byteLength(JSON.stringify(value))>262000)throw new Error('MCP result has no original pending request or admitted outcome')
    await this.#emit({type:'acp.tool_result',request:value.request,call:value.call,outcome:immutable(value.outcome) as Json})
    // A known child outcome survives a lost response acknowledgement. Delivery
    // is a separate observation. Unknown effects never become a retryable result.
    if(value.outcome.status==='unknown'){this.#failed();throw new Error('Original Berry Tool effects are unknown')}
    await this.#write({type:'result',id:value.request,outcome:immutable(value.outcome) as Json})
    this.#pending.delete(value.request)
    await this.#emit({type:'acp.tool_result_submitted',request:value.request})
  }
  #write(value:Json){
    const line=JSON.stringify(value)+'\n'
    if(Buffer.byteLength(line)>2097152)return Promise.reject(new Error('MCP input frame exceeds allowance'))
    const result=this.#writes.then(async()=>{await this.#process.ready;await this.#process.write(line,false,AbortSignal.any([this.#lifetime.signal,AbortSignal.timeout(2000)]))})
    this.#writes=result;return result
  }
  close(){return this.#closing ??= (async()=>{
    this.#lifetime.abort();this.#reject(new Error('Scoped MCP transport closed'))
    await this.#process.stop();await this.#process.done;await this.#reading
    if(this.#process.cleanupFailure)throw new Error('Scoped MCP cleanup is unconfirmed')
    this.#pending.clear()
  })()}
}
