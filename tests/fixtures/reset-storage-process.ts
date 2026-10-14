import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {SqliteStore} from '../../adapters/stores/sqlite.ts'
import {encode} from '../../machine/memory/value.ts'
import {createRecord} from '../../machine/history/record.ts'
import {reference} from '../../machine/memory/reference.ts'
import type {Commit} from '../../machine/history/store.ts'

const [mode,path]=process.argv.slice(2)
if(!path)throw Error('Missing isolated storage path')
const store=new SqliteStore(path)
const previous=store.boundaries().at(-1)!
// This accepted write is still in WAL when Reset starts. Every interruption
// must retain it in the old generation or publish the complete new origin.
store.append(previous.sequence+1,encode(createRecord({version:1,machineId:'reset-storage',sequence:previous.sequence+1,
 previous:reference(previous.hash),events:[{type:'accepted-before-reset'}],values:[]},{},()=>false)))
const sequence=store.boundaries().at(-1)!.sequence+1
const commit={version:1,machineId:'reset-storage',sequence,previous:null,events:[],values:[]} satisfies Commit
const pause=()=>{
 fs.writeSync(1,'checkpoint\n')
 Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,30000)
 throw Error('Controller did not interrupt the fixture')
}
const write=fs.writeFileSync,rename=fs.renameSync
fs.writeFileSync=(...args:Parameters<typeof fs.writeFileSync>)=>{
 if(mode==='before-intent'&&args[0]===path+'.reset')pause()
 write(...args)
 if(mode==='after-intent'&&args[0]===path+'.reset')pause()
}
fs.renameSync=(...args:Parameters<typeof fs.renameSync>)=>{
 rename(...args)
 if(mode==='after-retire'&&args[0]===path)pause()
 if(mode==='after-publish'&&args[0]===path+'.reset-new')pause()
}
syncBuiltinESMExports()
store.reset(sequence,encode(createRecord(commit,{},()=>false)))
store.close()
