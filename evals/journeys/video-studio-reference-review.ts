import assert from 'node:assert/strict'
import {createReadStream} from 'node:fs'
import {references} from '../../machine/memory/memory.ts'
import {readFile} from '../../machine/files.ts'
import type {DesktopSession} from '../windows/session.ts'
import {retainedProject} from '../fixtures/video-studio-budget-recovery.ts'
import {configureReferenceMachine,type ReferenceTrial} from './video-studio-reference-live.ts'
import {allAgents} from '../../tests/fixtures/client-navigation.ts'
export type ReviewTrial=ReferenceTrial&{source:{path:string;sha256:string}}
export default async function run(session:DesktopSession,input:ReviewTrial){
  const {signal,expect}=session, retained=await retainedProject(input.source,signal), project=retained.project
  assert.equal(project.pending,null);assert.ok(project.edits.length>=2)
  const reference=readFile(await retained.history.value(project.plan.references[0].file.$ref))
  assert.equal(reference.sha256,input.reference.sha256);assert.equal(reference.bytes,input.reference.bytes)
  await session.evidence.save('original/history.bundle',createReadStream(input.source.path),'application/octet-stream')
  await session.evidence.json('original-project',project)
  try{
    await configureReferenceMachine(session,input)
    for(const ref of references(project))assert.equal(await session.api.admit(await retained.history.export(ref),signal),ref)
  }finally{await retained.history.close()}
  let api=session.api,page=session.page
  await page.setViewportSize({width:1440,height:1000});await allAgents(page)
  await page.getByRole('button',{name:'Open Video Studio',exact:true}).click()
  let frame=page.frameLocator('#workspace-dock iframe'),composer=page.getByRole('textbox',{name:'Message',exact:true})
  await expect(frame.getByText('No project yet. Describe the film you want in the conversation.',{exact:true})).toBeVisible()
  await composer.fill(JSON.stringify({operation:'restore_project',source:`Review the retained completed project from ${input.source.sha256}. Restore exactly. Do not generate or revise media.`,project}));await composer.press('Enter')
  const instance=(await session.wait(async()=>(await api.instances(signal)).find(i=>i.title==='Video Studio'),Boolean))!
  try{
    await expect.poll(async()=>(await api.calls(instance.executionId,signal)).calls.filter(c=>c.name==='restore_project'&&c.outcome?.status==='completed').length,{timeout:180000}).toBe(1)
    await session.wait(()=>api.inspect(instance.executionId,signal),v=>v.waitingInput&&v.calls.every(c=>c.outcome))
    const trace=await api.calls(instance.executionId,signal)
    const restored=trace.calls.find(c=>c.name==='restore_project')!
    assert.deepEqual((restored.outcome!.content as any).project,project)
    assert.equal(trace.calls.filter(c=>c.name&&['video_studio','revise_shot','generate_image','video.clip','video.music'].includes(c.name)).length,0)
    await session.evidence.json('trace',trace)
    const refresh=frame.getByRole('button',{name:'Refresh',exact:true})
    await refresh.click()
    const versions=frame.getByRole('combobox',{name:'Film version',exact:true})
    // Observe the page's actual finished refresh; do not inject another bridge
    // request while its asynchronous handler is still acquiring the outbox.
    await expect(versions.locator('option')).toHaveCount(project.edits.length+1)
    await expect(refresh).toBeEnabled();await expect(frame.locator('#error')).toBeEmpty()
    const key=(i:number)=>`edit:Edit ${i+1}:${project.edits[i].file.$ref}`
    await versions.selectOption(key(0));await expect(versions).toHaveValue(key(0))
    await versions.selectOption(key(project.edits.length-1));await expect(versions).toHaveValue(key(project.edits.length-1))
    const video=frame.locator('video')
    await expect.poll(()=>video.evaluate(el=>(el as HTMLVideoElement).duration)).toBe(input.durationSeconds)
    await video.evaluate(async el=>{const v=el as HTMLVideoElement;v.muted=true;await v.play()})
    await session.wait(()=>video.evaluate(el=>(el as HTMLVideoElement).currentTime),v=>v>.2)
    await video.evaluate(el=>{const v=el as HTMLVideoElement;v.pause();v.currentTime=12})
    await session.wait(()=>frame.locator('body').evaluate(async()=>(await (window as any).berryUI.readDraft('playback')).value?.seconds),v=>v===12)
    await session.evidence.save('film.png',await page.screenshot(),'image/png')
    const before=await api.resource('usage',signal)
    await session.close();await session.launch(undefined,{credentials:false});await session.attachLocal()
    api=session.api;page=session.page;frame=page.frameLocator('#workspace-dock iframe')
    await page.getByRole('button',{name:'Switch to Video Studio',exact:true}).click()
    await expect(page.getByRole('textbox',{name:'Message',exact:true})).toBeEditable()
    await expect(frame.getByRole('combobox',{name:'Film version',exact:true})).toHaveValue(key(project.edits.length-1))
    await session.wait(()=>frame.locator('video').evaluate(el=>(el as HTMLVideoElement).currentTime),v=>Math.abs(v-12)<.1)
    assert.deepEqual(await api.resource('usage',signal),before)
    await session.evidence.save('restored.png',await page.screenshot(),'image/png')
    await session.evidence.json('result',{versions:project.edits.length,seconds:input.durationSeconds,position:12,restoredWithoutGeneration:true,mediaGenerations:0})
  }finally{
    await session.evidence.json('usage',await api.resource('usage',AbortSignal.timeout(15000)))
    await session.evidence.json('final-calls',await api.calls(instance.executionId,AbortSignal.timeout(15000)))
  }
}
