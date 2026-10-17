import {posix,win32} from 'node:path'
import {createHash} from 'node:crypto'
import {RequestError, type ReadTextFileRequest, type WriteTextFileRequest, type JsonRpcId} from '@agentclientprotocol/sdk'
import type {ComputerTextAccess} from '../computer/contract.ts'
import {Refusal} from '../../adapters/workspace/workspace.ts'
import {immutable,type Json} from '../../machine/memory/value.ts'

// One native use's observed file revisions. Workspace owns path policy, CAS and
// publication; this adapter neither reads another host nor invents a version.
// ACP sets no size on file content: a read is bounded only by the frame its
// reply travels in, and History keeps a written file's size and digest.
export class ACPFiles {
  readonly #versions=new Map<string,string>()
  readonly #paths=new Set<string>()
  readonly #pending=new Set<Promise<unknown>>()
  #count=0
  #closed=false
  readonly #computer:ComputerTextAccess
  readonly #platform:string
  readonly #active:(session:string)=>boolean
  readonly #emit:(value:Json)=>Promise<void>
  readonly #failed:()=>void
  readonly #replyBytes:number
  constructor(computer:ComputerTextAccess,platform:string,active:(session:string)=>boolean,
    emit:(value:Json)=>Promise<void>,failed:()=>void,replyBytes:number){
    this.#computer=computer;this.#platform=platform;this.#active=active;this.#emit=emit;this.#failed=failed;this.#replyBytes=replyBytes
  }
  get pending(){return this.#pending.size>0}
  read(params:ReadTextFileRequest,id:JsonRpcId,signal:AbortSignal) {
    return this.#use('fs/read_text_file',params,id,signal,async()=>{
      const result=await this.#computer.readText(params.path,params.line ?? 1,params.limit ?? undefined,this.#replyBytes,signal)
      if(Buffer.byteLength(JSON.stringify({jsonrpc:'2.0',id,result:{content:result.content}}))+1>this.#replyBytes)
        throw new Refusal('The requested lines do not fit in one reply; request fewer lines')
      this.#versions.set(params.path,result.version)
      return {wire:{content:result.content},evidence:{version:result.version,bytes:Buffer.byteLength(result.content)}}
    })
  }
  write(params:WriteTextFileRequest,id:JsonRpcId,signal:AbortSignal) {
    return this.#use('fs/write_text_file',params,id,signal,async()=>{
      const result=await this.#computer.writeText(params.path,params.content,this.#versions.get(params.path),signal)
      this.#versions.set(params.path,result.version)
      return {wire:{},evidence:{version:result.version}}
    })
  }
  #use<T extends Json>(method:string,params:ReadTextFileRequest|WriteTextFileRequest,id:JsonRpcId,signal:AbortSignal,
    operation:()=>Promise<{wire:T;evidence:Json}>):Promise<T> {
    if(this.#closed || signal.aborted || !this.#active(params.sessionId) || this.#paths.has(params.path) || this.#pending.size>=4 || ++this.#count>64
      || params.path.length>4096 || params.path.includes('\0') || !(this.#platform==='win32' ? win32 : posix).isAbsolute(params.path))
      return Promise.reject(RequestError.invalidParams('File request is outside its active session, absolute workspace path or allowance'))
    this.#paths.add(params.path)
    const work=(async()=>{
      try {
        const {content,...request}=params as WriteTextFileRequest
        await this.#emit({type:'acp.file_requested',method,request:id,native:immutable(request) as Json,
          ...(typeof content==='string' ? {content:{bytes:Buffer.byteLength(content),sha256:'sha256:'+createHash('sha256').update(content).digest('hex')}} : {})})
        signal.throwIfAborted()
        if(this.#closed || !this.#active(params.sessionId))throw new Error('File request ended before dispatch')
        const result=await operation()
        await this.#emit({type:'acp.file_completed',method,request:id,result:result.evidence})
        return result.wire
      } catch(error) {
        if(error instanceof Refusal){
          await this.#emit({type:'acp.file_refused',method,request:id})
          throw RequestError.invalidParams('Workspace access was refused: '+error.message.replace(/\.?$/,'.')+' Replace only after reading the current file in this session; no replacement was accepted.')
        }
        this.#failed()
        throw RequestError.internalError(undefined,'Workspace operation is unconfirmed and was not repeated')
      }
    })().finally(()=>{this.#paths.delete(params.path);this.#pending.delete(work)})
    this.#pending.add(work);return work
  }
  async close(){this.#closed=true;await Promise.allSettled(this.#pending);this.#versions.clear()}
}
