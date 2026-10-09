import {posix,win32} from 'node:path'
import {RequestError, type ReadTextFileRequest, type WriteTextFileRequest, type JsonRpcId} from '@agentclientprotocol/sdk'
import type {ComputerTextAccess} from '../computer/contract.ts'
import {Refusal} from '../../adapters/workspace/workspace.ts'
import {immutable,type Json} from '../../machine/memory/value.ts'

// One native use's observed file revisions. Workspace owns path policy, CAS and
// publication; this adapter neither reads another host nor invents a version.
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
  constructor(computer:ComputerTextAccess,platform:string,active:(session:string)=>boolean,
    emit:(value:Json)=>Promise<void>,failed:()=>void){
    this.#computer=computer;this.#platform=platform;this.#active=active;this.#emit=emit;this.#failed=failed
  }
  get pending(){return this.#pending.size>0}
  read(params:ReadTextFileRequest,id:JsonRpcId,signal:AbortSignal) {
    return this.#use('fs/read_text_file',params,id,signal,async()=>{
      const result=await this.#computer.readText(params.path,params.line ?? 1,params.limit ?? undefined,signal)
      this.#versions.set(params.path,result.version)
      return {wire:{content:result.content},evidence:result}
    })
  }
  write(params:WriteTextFileRequest,id:JsonRpcId,signal:AbortSignal) {
    return this.#use('fs/write_text_file',params,id,signal,async()=>{
      if(Buffer.byteLength(params.content)>131072)throw new Refusal('File content exceeds 128 KiB')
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
        await this.#emit({type:'acp.file_requested',method,request:id,native:immutable(params) as Json})
        signal.throwIfAborted()
        if(this.#closed || !this.#active(params.sessionId))throw new Error('File request ended before dispatch')
        const result=await operation()
        await this.#emit({type:'acp.file_completed',method,request:id,result:result.evidence})
        return result.wire
      } catch(error) {
        if(error instanceof Refusal){
          await this.#emit({type:'acp.file_refused',method,request:id})
          throw RequestError.invalidParams('Workspace access was refused. Reads are bounded UTF-8; replace only after reading the current file in this session. No replacement was accepted.')
        }
        this.#failed()
        throw RequestError.internalError(undefined,'Workspace operation is unconfirmed and was not repeated')
      }
    })().finally(()=>{this.#paths.delete(params.path);this.#pending.delete(work)})
    this.#pending.add(work);return work
  }
  async close(){this.#closed=true;await Promise.allSettled(this.#pending);this.#versions.clear()}
}
