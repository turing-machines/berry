import type {AuthMethod, InitializeResponse} from '@agentclientprotocol/sdk'
import type {Launch} from '../../machine/computer.ts'
import type {Environment} from '../../machine/secrets.ts'

export function authenticationObservation(value:InitializeResponse) {
  // A terminal's declared environment may contain credentials. It is handed to
  // Computer over its private launch channel, not copied into ordinary History.
  return {...value,authMethods:value.authMethods?.map(method=>{
    if(!('type' in method) || method.type!=='terminal')return method
    const {env,...rest}=method
    return {...rest,...(env ? {environmentNames:Object.keys(env),environmentValuesWithheld:true} : {})}
  }) ?? []}
}

// The descriptor can append arguments and override environment, never supply
// another executable. The reviewed invocation and host scope remain original.
export function terminalAuthentication(base: Readonly<{launch:Launch;environment:Environment}>, method:AuthMethod, platform:string) {
  if (!('type' in method) || method.type!=='terminal')throw new Error('Expected a declared terminal authentication method')
  const args=method.args ?? [], env=Object.entries(method.env ?? {})
  if(args.length>64 || args.some(arg=>typeof arg!=='string' || arg.includes('\0') || arg.length>8192)
    || env.length>64 || env.some(([name,value])=>!name || /[=\0]/u.test(name) || name.length>256 || typeof value!=='string' || value.includes('\0') || value.length>8192)
    || Buffer.byteLength(JSON.stringify({args,env}))>65536)throw new Error('Terminal authentication declaration exceeds its allowance')
  const key=(name:string)=>platform==='win32' ? name.toUpperCase() : name
  if(new Set(env.map(([name])=>key(name))).size!==env.length)throw new Error('Conflicting terminal authentication environment names')
  const overridden=new Set(env.map(([name])=>key(name)))
  return {launch:{...base.launch,args:[...base.launch.args ?? [],...args],terminal:{cols:100,rows:28}},
    environment:[...base.environment.filter(item=>!overridden.has(key(item.name))),...env.map(([name,value])=>({name,value}))]}
}
