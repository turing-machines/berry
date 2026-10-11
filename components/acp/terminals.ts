import {posix,win32} from 'node:path'
import {RequestError,type CreateTerminalRequest,type TerminalExitStatus,type JsonRpcId} from '@agentclientprotocol/sdk'
import type {Launch,ProcessHandle} from '../../machine/computer.ts'
import type {Environment} from '../../machine/secrets.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {address,immutable,type Json} from '../../machine/memory/value.ts'

type Terminal={process:ProcessHandle;output:string;truncated:boolean;bytes:number;limit:number;done:Promise<void>;exit?:TerminalExitStatus;failure?:true;released:boolean;last:number}
type Access={platform:string;directory(path:string):Promise<string>;own(id:string,launch:Launch,environment:Environment,signal:AbortSignal):Promise<ProcessHandle>}

// One ACP use owns the handles it opened and each bounded output tail. Computer
// remains process supervisor. Released handles and a lost native use never reopen.
export class ACPTerminals {
  readonly #access:Access
  readonly #base:{launch:Launch;environment:Environment}
  readonly #clock:Clock
  readonly #call:string
  readonly #active:(session:string)=>boolean
  readonly #emit:(value:Json)=>Promise<void>
  readonly #failed:()=>void
  readonly #uses=new Map<string,Terminal>()
  readonly #requests=new Set<Promise<unknown>>()
  readonly #lifetime=new AbortController()
  #sequence=0
  #opening=0
  #snapshots=0
  #closed=false
  #closing:Promise<void>|undefined
  constructor(access:Access,base:{launch:Launch;environment:Environment},clock:Clock,call:string,active:(session:string)=>boolean,
    emit:(value:Json)=>Promise<void>,failed:()=>void){
    this.#access=access;this.#base=base;this.#clock=clock;this.#call=call;this.#active=active;this.#emit=emit;this.#failed=failed
  }
  get pending(){return this.#requests.size>0}
  #request<T>(session:string,signal:AbortSignal,perform:()=>Promise<T>):Promise<T>{
    if(this.#closed || signal.aborted || !this.#active(session) || this.#requests.size>=16)return Promise.reject(RequestError.invalidParams('Terminal request is outside its active native use'))
    const work=perform().finally(()=>this.#requests.delete(work));this.#requests.add(work);return work
  }
  create(params:CreateTerminalRequest,id:JsonRpcId,signal:AbortSignal){
    return this.#request(params.sessionId,signal,async()=>{
      const limit=params.outputByteLimit ?? 65536, cwd=params.cwd ?? this.#base.launch.cwd, args=params.args ?? [], env=params.env ?? []
      if(this.#uses.size+this.#opening>=4 || this.#sequence>=8 || !Number.isSafeInteger(limit) || limit<0 || limit>131072
        || !params.command || params.command.length>4096 || params.command.includes('\0') || args.length>64 || args.some(arg=>arg.includes('\0'))
        || env.length>64 || env.some(item=>!item.name || /[=\0]/u.test(item.name) || item.value.includes('\0'))
        || Buffer.byteLength(JSON.stringify(params))>65536 || !(this.#access.platform==='win32' ? win32 : posix).isAbsolute(cwd))
        throw RequestError.invalidParams('Terminal launch exceeds its command, workspace or output allowance')
      const key=(name:string)=>this.#access.platform==='win32' ? name.toUpperCase() : name
      const names=new Set(env.map(item=>key(item.name)))
      if(names.size!==env.length)throw RequestError.invalidParams('Duplicate terminal environment names')
      const sequence=++this.#sequence, terminalId=address(this.#call).slice(7,31)+'-terminal-'+sequence
      this.#opening++
      try {
      await this.#emit({type:'acp.terminal_requested',request:id,terminalId,native:immutable({...params,env:env.map(({name})=>({name})),environmentValuesWithheld:true}) as Json})
      signal.throwIfAborted()
      const directory=await this.#access.directory(cwd)
      if(this.#closed || !this.#active(params.sessionId))throw RequestError.invalidParams('Terminal use ended before launch')
      const process=await this.#access.own(this.#call+':terminal:'+sequence,{command:params.command,args,cwd:directory,
        timeout:this.#base.launch.timeout,bytes:1048576,inputBytes:1,orderedOutput:true,
        ...(this.#base.launch.inheritEnvironment ? {inheritEnvironment:this.#base.launch.inheritEnvironment} : {})},
      [...this.#base.environment.filter(item=>!names.has(key(item.name))),...env],signal).catch(()=>{
        this.#failed();throw RequestError.internalError(undefined,'Original terminal owner admission is unconfirmed; no replacement was launched')
      })
      const terminal:Terminal={process,output:'',truncated:false,bytes:0,limit,done:Promise.resolve(),released:false,last:0}
      this.#uses.set(terminalId,terminal)
      terminal.done=this.#observe(terminalId,terminal)
      void terminal.done.catch(()=>{})
      try {
        if(this.#closed){await process.stop();await terminal.done;throw new Error('Terminal closed while opening')}
        await process.ready
        try {await process.write('',true,signal)}
        catch(error) {
          // A short command can finish before its empty stdin close is delivered.
          // Admit only its original, fully observed exit; never repeat input or
          // treat an uncertain/live process as a completed terminal.
          signal.throwIfAborted()
          if((await process.read()).state!=='exited')throw error
          await terminal.done
        }
        return {terminalId}
      }
      catch {this.#failed();throw RequestError.internalError(undefined,'Terminal opening is unconfirmed; it was not repeated')}
      } finally {this.#opening--}
    })
  }
  async #observe(id:string,terminal:Terminal){
    let cursor=0
    try {
      for(;;){
        const page=await terminal.process.observe(cursor,500,this.#lifetime.signal)
        cursor=page.cursor
        if(typeof page.output!=='string')throw new Error('Computer did not provide negotiated ordered output')
        const text=page.output
        terminal.bytes+=Buffer.byteLength(text)
        const buffer=Buffer.from(terminal.output+text)
        let start=Math.max(0,buffer.length-terminal.limit)
        if(start)terminal.truncated=true
        while(start<buffer.length && (buffer[start]! & 0xc0)===0x80)start++
        terminal.output=buffer.subarray(start).toString('utf8')
        await terminal.process.discard(cursor)
        if(page.truncated || page.timedOut || page.reason || terminal.bytes>8*1048576)throw new Error('Terminal transport output is incomplete or exceeds allowance')
        if(page.state==='exited' && !page.more){
          await terminal.process.stop();await terminal.process.done
          if(terminal.process.cleanupFailure)throw new Error('Terminal cleanup is unconfirmed')
          terminal.exit={exitCode:page.exitCode,...(page.signal==null ? {} : {signal:String(page.signal)})}
          await this.#publish(id,terminal);return
        }
        if(text && this.#snapshots<32 && this.#clock.now()-terminal.last>=1000){
          this.#snapshots++;terminal.last=this.#clock.now();await this.#publish(id,terminal)
        }
      }
    } catch {
      terminal.failure=true;this.#failed()
      throw RequestError.internalError(undefined,'Terminal output or cleanup is unconfirmed')
    }
  }
  #publish(terminalId:string,terminal:Terminal){return this.#emit(immutable({type:'acp.terminal',terminalId,...this.#output(terminal)}) as Json)}
  #output(terminal:Terminal){return {output:terminal.output,truncated:terminal.truncated,...(terminal.exit ? {exitStatus:terminal.exit} : {})}}
  #get(id:string){const value=this.#uses.get(id);if(!value || value.released || value.failure)throw RequestError.invalidParams('Terminal is released, unknown or unconfirmed');return value}
  output(session:string,id:string,signal:AbortSignal){return this.#request(session,signal,async()=>this.#output(this.#get(id)))}
  wait(session:string,id:string,signal:AbortSignal){return this.#request(session,signal,async()=>{
    const terminal=this.#get(id)
    let abort:(()=>void)|undefined
    try {
      await Promise.race([terminal.done,new Promise<never>((_,reject)=>{
        abort=()=>reject(RequestError.internalError(undefined,'Terminal wait cancelled; the original command was not repeated'))
        signal.addEventListener('abort',abort,{once:true});if(signal.aborted)abort()
      })])
      return terminal.exit!
    } finally {if(abort)signal.removeEventListener('abort',abort)}
  })}
  kill(session:string,id:string,signal:AbortSignal){return this.#request(session,signal,async()=>{
    const terminal=this.#get(id);await terminal.process.stop();await terminal.done;return {}
  })}
  release(session:string,id:string,signal:AbortSignal){return this.#request(session,signal,async()=>{
    const terminal=this.#get(id);terminal.released=true
    await terminal.process.stop();await terminal.done;this.#uses.delete(id);return {}
  })}
  close(){return this.#closing ??= this.#close()}
  async #close(){
    this.#closed=true
    const stop=()=>Promise.allSettled([...this.#uses.values()].map(async terminal=>{
      await terminal.process.stop();await terminal.done
      if(terminal.process.cleanupFailure)throw new Error('Terminal cleanup is unconfirmed')
    }))
    const stopped=await stop()
    // Closing can race an already-admitted creation. That creation joins its
    // original owner itself; include it in the final cleanup observation too.
    await Promise.allSettled(this.#requests)
    const admitted=await stop()
    this.#lifetime.abort()
    if([...stopped,...admitted].some(item=>item.status==='rejected'))throw new Error('ACP terminal cleanup is unconfirmed')
    this.#uses.clear()
  }
}
