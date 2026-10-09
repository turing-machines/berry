import assert from 'node:assert/strict'
import {createReadStream} from 'node:fs'
import {references} from '../../machine/memory/memory.ts'
import {readFile} from '../../machine/files.ts'
import type {DesktopSession} from '../windows/session.ts'
import {budgetRecovery} from '../fixtures/video-studio-budget-recovery.ts'
import {configureReferenceMachine,type ReferenceTrial} from './video-studio-reference-live.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'
import {isObject} from '../../utils/object.ts'
export type RecoveryTrial=ReferenceTrial&{source:{path:string;sha256:string;call:string}}
const object=(value:unknown)=>{assert.ok(isObject(value));return value}
export default async function run(session:DesktopSession,input:RecoveryTrial){
  const {signal,expect}=session
  const original=await budgetRecovery(input.source,signal)
  const reference=readFile(await original.history.value(original.original.plan.references[0].file.$ref))
  assert.equal(reference.sha256,input.reference.sha256);assert.equal(reference.bytes,input.reference.bytes)
  await session.evidence.save('original/history.bundle',createReadStream(input.source.path),'application/octet-stream')
  await session.evidence.json('recovery',original.provenance)
  await session.evidence.json('original-project',original.original)
  try{
    await configureReferenceMachine(session,input)
    for(const ref of references(original.recovered))assert.equal(await session.api.admit(await original.history.export(ref),signal),ref)
  }finally{await original.history.close()}
  let api=session.api,page=session.page
  await page.setViewportSize({width:1440,height:1000});await allAgents(page)
  await page.getByRole('button',{name:'Open Video Studio',exact:true}).click()
  let composer=page.getByRole('textbox',{name:'Message',exact:true})
  let frame=page.frameLocator('#workspace-dock iframe')
  await expect(composer).toBeEditable()
  await expect(frame.getByText('No project yet. Describe the film you want in the conversation.',{exact:true})).toBeVisible({timeout:30000})
  const source='Explicit recovery from '+input.source.sha256+'; '+input.source.call+' was refused by machine spending admission before provider effects. Only that pending intent is cleared; its original outcome remains in generations. Restore this exact document without generating new media.'
  await composer.fill(JSON.stringify({operation:'restore_project',source,project:original.recovered}));await composer.press('Enter')
  const instance=(await session.wait(async()=>(await api.instances(signal)).find(i=>i.title==='Video Studio'),Boolean))!
  const trace=()=>api.calls(instance.executionId,signal)
  try{
    await expect.poll(async()=>(await trace()).calls.filter(c=>c.name==='restore_project'&&c.outcome?.status==='completed').length,{timeout:180000}).toBe(1)
    await session.wait(()=>api.inspect(instance.executionId,signal),v=>v.waitingInput&&v.calls.every(c=>c.outcome))
    const restored=(await trace()).calls.find(c=>c.name==='restore_project')!
    assert.deepEqual(object(restored.outcome!.content).project,original.recovered)
    assert.equal((await trace()).calls.filter(c=>c.name==='video_studio'||c.name==='generate_image'||c.name==='video.clip'||c.name==='video.music').length,0)
    await frame.getByRole('button',{name:'Refresh',exact:true}).click()
    await expect(frame.getByRole('heading',{name:original.original.plan.title,exact:true})).toBeVisible()
    await session.evidence.save('restored-original.png',await page.screenshot(),'image/png')
    await composer.fill(`The total budget for this film is now USD 50, including the original trial. Revise only zero-based shot ${original.correction.replace} using this exact correction: ${original.correction.instruction} Keep the original soundtrack and every other scene. Do not start a new film.`)
    await composer.press('Enter')
    const worker=(await session.wait(async()=>(await trace()).calls.find(c=>c.name==='revise_shot'&&c.executionId===instance.executionId),Boolean))!
    assert.ok(worker.childId)
    assert.equal(object(worker.args).index,original.correction.replace)
    await session.wait(()=>api.inspect(instance.executionId,signal),v=>v.waitingInput)
    const after=(await api.history(instance.id,signal)).end
    await composer.fill('What is the current status? Do not start another revision.');await composer.press('Enter')
    await expect.poll(async()=>(await api.history(instance.id,signal,{after})).records.filter(r=>r.direction==='output'&&r.kind==='message').length,{timeout:120000}).toBeGreaterThan(0)
    assert.equal((await api.inspect(worker.childId,signal)).outcome,null)
    await session.evidence.json('status',await api.history(instance.id,signal,{after}))
    const completed=await session.wait(()=>api.inspect(worker.childId!,signal),v=>v.outcome!==null)
    await session.evidence.json('worker',completed)
    assert.equal(completed.outcome?.status,'completed',JSON.stringify(completed.outcome))
    const output=object(completed.outcome!.content),file=object(output.file)
    assert.equal(output.seconds,input.durationSeconds)
    await session.evidence.save('film.mp4',api.file(String(file.$ref),signal),'video/mp4')
    await frame.getByRole('button',{name:'Refresh',exact:true}).click()
    // Finish the page-owned read before an independent observer uses its bridge.
    // Otherwise our own pending request can interrupt the page's refresh.
    await expect(frame.getByRole('combobox',{name:'Film version',exact:true}).locator('option')).toHaveCount(original.original.edits.length+2)
    await expect(frame.getByRole('button',{name:'Refresh',exact:true})).toBeEnabled()
    await expect(frame.locator('#error')).toBeEmpty()
    await expect(frame.locator('video')).toBeVisible()
    const project=object(await frame.locator('body').evaluate(async()=>{
      const ui=(window as any).berryUI
      for(let n=0;n<200&&(await ui.pending()).length;n++)await new Promise(resolve=>setTimeout(resolve,100))
      if((await ui.pending()).length)throw Error('Another UI read remains pending')
      const id=crypto.randomUUID();await ui.submit('load',{},id)
      for(let n=0;n<300;n++){
        const r=await ui.inspect(id)
        if(r.outcome){await ui.acknowledge(id);if(r.outcome.status!=='completed')throw Error(JSON.stringify(r.outcome));return r.outcome.content.value}
        if(r.refused)throw Error(r.refused)
        await new Promise(resolve=>setTimeout(resolve,100))
      }throw Error('Read did not finish')
    }))
    await session.evidence.json('project',project)
    assert.deepEqual(project.music,original.original.music)
    assert.ok(Array.isArray(project.shots)&&project.shots.length===original.original.shots.length)
    const unchanged=project.shots.filter((shot,index)=>index!==original.correction.replace&&(assert.deepEqual(shot,original.original.shots[index]),true))
    assert.notDeepEqual(object(project.shots[original.correction.replace]).file,original.original.shots[original.correction.replace].file)
    assert.deepEqual(object((project.edits as any[])[0]).file,original.original.edits[0].file)
    assert.equal(project.pending,null)
    const edits=project.edits as any[]
    assert.deepEqual(object(edits.at(-1)).file,file)
    const finalVersion=`edit:Edit ${edits.length}:${file.$ref}`
    await frame.getByRole('combobox',{name:'Film version',exact:true}).selectOption(finalVersion)
    await expect(frame.getByRole('combobox',{name:'Film version',exact:true})).toHaveValue(finalVersion)
    const finalTrace=await trace()
    assert.equal(finalTrace.calls.filter(c=>c.name==='revise_shot'&&c.executionId===instance.executionId).length,1)
    assert.equal(finalTrace.calls.filter(c=>c.name==='video_studio'||c.name==='video.music').length,0)
    assert.equal(finalTrace.calls.filter(c=>c.name==='video.clip').length,1)
    assert.equal(finalTrace.calls.filter(c=>c.name==='generate_image').length,1)
    const selected=finalTrace.calls.find(c=>c.name==='generate_image')!
    assert.equal(object(object(selected.outcome!.content).imageSelection).id,'sunburst_final')
    await session.evidence.json('trace',finalTrace)
    const video=frame.locator('video')
    await expect.poll(()=>video.evaluate(el=>(el as HTMLVideoElement).duration)).toBe(input.durationSeconds)
    await video.evaluate(async el=>{const v=el as HTMLVideoElement;v.muted=true;await v.play()})
    await session.wait(()=>video.evaluate(el=>(el as HTMLVideoElement).currentTime),t=>t>.2)
    await video.evaluate(el=>{const v=el as HTMLVideoElement;v.pause();v.currentTime=12})
    await session.wait(()=>frame.locator('body').evaluate(async()=>(await (window as any).berryUI.readDraft('playback')).value?.seconds),t=>t===12)
    await session.evidence.save('film.png',await page.screenshot(),'image/png')
    await session.wait(()=>api.inspect(instance.executionId,signal),v=>v.waitingInput&&v.calls.every(c=>c.outcome))
    const before=await api.resource('usage',signal)
    await session.close();await session.launch(undefined,{credentials:false});await session.attachLocal()
    api=session.api;page=session.page;composer=page.getByRole('textbox',{name:'Message',exact:true});frame=page.frameLocator('#workspace-dock iframe')
    await page.getByRole('button',{name:'Switch to Video Studio',exact:true}).click()
    await expect(composer).toBeEditable()
    await expect(frame.getByRole('heading',{name:original.original.plan.title,exact:true})).toBeVisible()
    await expect(frame.getByRole('combobox',{name:'Film version',exact:true})).toHaveValue(finalVersion)
    await session.wait(()=>frame.locator('video').evaluate(el=>(el as HTMLVideoElement).currentTime),t=>Math.abs(t-12)<.1)
    assert.deepEqual(await api.resource('usage',signal),before)
    await session.evidence.save('restored.png',await page.screenshot(),'image/png')
    await session.evidence.json('result',{originalShots:original.original.shots.length,unchangedShots:unchanged.length,originalMusic:true,revisions:1,fullProductions:0,seconds:output.seconds,requestedSeconds:input.durationSeconds,restoredWithoutGeneration:true,statusWhilePending:true})
  }finally{
    await session.evidence.json('usage',await api.resource('usage',AbortSignal.timeout(15000)))
    await session.evidence.json('final-calls',await api.calls(instance.executionId,AbortSignal.timeout(15000)))
  }
}
