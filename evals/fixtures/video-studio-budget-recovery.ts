import assert from 'node:assert/strict'
import {createReadStream} from 'node:fs'
import {createHash} from 'node:crypto'
import {stat} from 'node:fs/promises'
import {History} from '../../machine/history/history.ts'
import {BundleStore} from '../../adapters/stores/bundle.ts'
import {readEvent} from '../../machine/control/events.ts'
import {isObject} from '../../utils/object.ts'
import type {Call,Outcome} from '../../machine/control/call.ts'

export async function retainedProject(source: {path: string; sha256: string}, signal: AbortSignal, complete = true) {
  const hash=createHash('sha256')
  for await(const chunk of createReadStream(source.path))hash.update(chunk)
  assert.equal('sha256:'+hash.digest('hex'),source.sha256)
  const history=await History.open(await BundleStore.open(createReadStream(source.path),{bytes:(await stat(source.path)).size,values:200000},signal),()=>{throw Error('Expected original History')})
  try {
    const calls=new Map<string,Call>(), outcomes=new Map<string,Outcome>()
    let project:Record<string,any>|undefined
    for(const commit of history.commits)for(const raw of commit.events){
      if(!isObject(raw)||typeof raw.type!=='string'||! /^(execution|call|port)\./.test(raw.type))continue
      const event=await readEvent(raw,ref=>history.value(ref))
      if(event.type==='execution.stepped')for(const call of event.calls)calls.set(call.id,call)
      if(event.type==='call.completed'){
        const call=calls.get(event.callId)!
        outcomes.set(event.callId,event.outcome)
        if(call.target?.id==="machine.instance.state.write"&&event.outcome.status==='completed'){
          assert.ok(call.args)
          const args=await history.value(call.args)
          if(isObject(args)&&args.key==='project'&&isObject(args.value))project=args.value
        }
      }
    }
    assert.ok(project && Array.isArray(project.edits) && Array.isArray(project.shots) && Array.isArray(project.plan?.shots))
    if (complete) assert.ok(project.edits.length && project.shots.length===project.plan.shots.length)
    else assert.ok(project.shots.length<=project.plan.shots.length)
    return {history,project,calls,outcomes}
  }catch(error){await history.close();throw error}
}

// Explicit operator recovery of a verified machine spending refusal, not a
// general retry rule and not an alteration of the original State or History.
export async function budgetRecovery(source: {path: string; sha256: string; call: string}, signal: AbortSignal) {
  const {history,project,calls,outcomes}=await retainedProject(source,signal)
  try {
    assert.equal(calls.get(source.call)?.target?.id,'video.clip')
    const refusal=outcomes.get(source.call)
    assert.equal(refusal?.status,'failed')
    assert.ok(isObject(refusal.content)&&isObject(refusal.content.error))
    assert.equal(refusal.content.error.type,'spending_threshold')
    assert.match(String(refusal.content.error.message),/^Dispatch stopped before effects:/)
    assert.equal(project.pending.kind,'clip');assert.equal(project.pending.role,'revision-clip');assert.equal(project.pending.job,undefined)
    const failure=project.generations.at(-1)
    assert.equal(failure.role,project.pending.role);assert.equal(failure.index,project.pending.index)
    assert.deepEqual(failure.outcome,refusal)
    const original=structuredClone(project),recovered={...project,pending:null}
    const correction=project.reviews.at(-1)
    assert.equal(correction.verdict,'revise');assert.equal(correction.replace,project.pending.index)
    assert.ok(correction.instruction?.trim())
    return {history,original,recovered,correction,provenance:{history:source.sha256,call:source.call,outcome:refusal,
      change:'Clear only the pending intent whose exact original machine receipt refuses dispatch before effects. All media, receipts and the failed original outcome remain retained.'}}
  }catch(error){await history.close();throw error}
}
