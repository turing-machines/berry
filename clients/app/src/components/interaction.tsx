import {Notice} from '../ui/notice.tsx'
import {useEffect, useRef, useState} from 'react'
import {Text, View} from 'react-native'
import {TextField} from '../ui/text-field.tsx'
import {interactionDefaults, readInteractionAnswer, type InteractionRequest, type InteractionAnswer, type FormValue} from '../../../../machine/ui/interaction.ts'
import {openExternalLink} from '../platform/external-link'
import {Button} from '../ui/button.tsx'
import {useTheme} from '../ui/theme.tsx'
import type {Json} from '../../../../machine/memory/value.ts'
import {isObject} from '../../../../utils/object.ts'
import type {Api} from '../../../shared/api.ts'
import {TerminalInput} from './terminal-input.tsx'
import {Details} from '../ui/collection.tsx'

const unconfirmedDraft = 'We could not confirm that your edits were saved. Reload the saved draft before sending.'

export function InteractionView({request, answer, disabled, submit, draft, api}: {
  api:Api;
  request: InteractionRequest; answer?: InteractionAnswer | undefined; disabled: boolean; submit(answer: InteractionAnswer): Promise<void>; draft(command:unknown):Promise<Json>
}) {
  const {color}=useTheme()
  const [values,setValues]=useState<Record<string,FormValue>>(()=>interactionDefaults(request))
  const [busy,setBusy]=useState(false), [error,setError]=useState('')
  const [ready,setReady]=useState(request.kind==='link')
  const [saving,setSaving]=useState(false)
  const [reload,setReload]=useState(0)
  const saved=useRef({version:0,failed:false,next:undefined as Record<string,FormValue>|undefined,writing:undefined as Promise<void>|undefined})
  const current=useRef(values)
  const draftRequest=useRef(draft)
  draftRequest.current=draft
  // The existing publication draft owns persistence and cross-view CAS. Only
  // one write is outstanding; keystrokes coalesce without a second store.
  useEffect(()=>{
    if(request.kind!=='form' || answer)return
    let active=true
    const state=saved.current
    void draftRequest.current({operation:'read_draft',name:'interaction'}).then(record=>{
      if(!active)return
      if(!isObject(record) || !Number.isSafeInteger(record.version) || Number(record.version)<0)throw new Error('Saved form is unavailable')
      if(Number(record.version)>0) {
        if(!isObject(record.value) || Object.entries(record.value).some(([id,value])=>{
          const field=request.fields.find(field=>field.id===id)
          return !field || !(typeof value==='string' && value.length<=8192 || typeof value==='number' && Number.isFinite(value)
            || typeof value==='boolean' || Array.isArray(value) && value.length<=64 && value.every(item=>typeof item==='string'))
        }))throw new Error('Saved form does not match this request')
        current.current=record.value as Record<string,FormValue>;setValues(current.current)
      } else {current.current=interactionDefaults(request);setValues(current.current)}
      state.version=Number(record.version);state.failed=false;state.next=undefined;setReady(true)
    }).catch(()=>{if(active){state.failed=true;setError('The saved form could not be loaded. Reload it to try again.')}})
    return()=>{active=false}
  // The parent keys this view by the publication and revision. A fresh bridge
  // callback from polling that same publication is not a request to reload its
  // draft, especially while a local write is still in flight.
  },[reload])
  const flush=():Promise<void>=>{
    const state=saved.current
    if(state.writing)return state.writing
    setSaving(true)
    state.writing=(async()=>{
      if(state.failed)throw new Error('The saved form changed or its last write is unconfirmed. Reopen it before submitting.')
      while(state.next) {
        const value=state.next;state.next=undefined
        const record=await draft({operation:'write_draft',name:'interaction',version:state.version,value})
        if(!isObject(record) || !Number.isSafeInteger(record.version) || Number(record.version)<=state.version)throw new Error('Form save is unconfirmed')
        state.version=Number(record.version)
      }
    })().catch(error=>{state.failed=true;setError(unconfirmedDraft);throw error}).finally(()=>{
      state.writing=undefined
      if(state.next && !state.failed)void flush().catch(()=>{})
      else setSaving(false)
    })
    return state.writing
  }
  const locked=disabled || busy || !!answer
  const fieldsLocked=locked || !ready || saved.current.failed
  const set=(id:string,value:FormValue|undefined)=>{
    const next=value===undefined ? Object.fromEntries(Object.entries(current.current).filter(([key])=>key!==id)) : {...current.current,[id]:value}
    current.current=next;setValues(next);saved.current.next=next
    void flush().catch(()=>{})
  }
  const send=async(action:'accept'|'decline'|'cancel')=>{
    try {
      const converted=request.kind==='form' ? Object.fromEntries(Object.entries(current.current).map(([id,value])=>{
        const field=request.fields.find(field=>field.id===id)!
        return [id,field.type==='number' || field.type==='integer' ? typeof value==='string' && value.trim() ? Number(value) : value : value]
      })) : undefined
      const response=readInteractionAnswer(request,{action,...(action==='accept' && converted ? {values:converted} : {})})
      setBusy(true);setError('')
      // Consent precedes navigation. Delivery retries recover only the original
      // answer through UIOutbox; they never reopen this external page.
      if(action==='accept' && request.kind==='link') await openExternalLink(request.url)
      if(action==='accept' && request.kind==='form') {await flush();while(saved.current.writing || saved.current.next)await flush()}
      await submit(response)
    } catch(error) {setError(request.kind==='form' && saved.current.failed ? unconfirmedDraft
      : error instanceof Error ? error.message : 'The answer could not be delivered')}
    finally {setBusy(false)}
  }
  return <View testID="interaction-request" style={{gap:12}}>
    <Text style={{color:color.ink,fontWeight:'600'}}>{request.title}</Text>
    <Text selectable style={{color:color.ink}}>{request.message}</Text>
    {request.details!==undefined && <Details label="Details"><Text selectable style={{color:color.secondary}}>{request.details}</Text></Details>}
    {request.kind==='link' ? <>
      <Text style={{color:color.ink,fontWeight:'600'}}>Continue to {new URL(request.url).hostname}</Text>
      <Text selectable style={{color:color.secondary}}>{request.url}</Text>
      <Text style={{color:color.secondary}}>Opens in your browser. Continuing does not confirm that sign-in or the external task has finished.</Text>
    </> : request.kind==='terminal' ? !answer && !disabled ? <TerminalInput api={api} channel={request.channel} use={request.use} enabled={!locked} completed={setReady} />
      : <Text style={{color:color.secondary}}>The terminal is shown only while this request is active. Reopening history does not start sign-in.</Text>
      : request.fields.map(field=>{
      const value=answer?.action==='accept' ? answer.values?.[field.id] : values[field.id]
      const choices=field.type==='string' || field.type==='multiple' ? field.choices : undefined
      return <View key={field.id} style={{gap:6}}>
        <Text style={{color:color.ink,fontWeight:'600'}}>{field.label}{field.required ? ' *' : ' (optional)'}</Text>
        {!!field.description && (field.type==='boolean' || choices) && <Text style={{color:color.secondary}}>{field.description}</Text>}
        {field.type==='boolean' ? <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>{[true,false].map(option=><Button key={String(option)}
          label={(option ? 'Yes' : 'No')+(value===option ? ' · Selected' : '')} selected={value===option} disabled={fieldsLocked} onPress={()=>set(field.id,option)} />)}</View>
          : choices ? <View style={{gap:6}}>{choices.map(choice=>{
            const selected=field.type==='multiple' ? Array.isArray(value) && value.includes(choice.value) : value===choice.value
            return <View key={choice.value} style={{gap:3}}><Button label={choice.label+(selected ? ' · Selected' : '')} selected={selected} disabled={fieldsLocked}
              onPress={()=>set(field.id,field.type==='multiple' ? selected ? (value as readonly string[]).filter(item=>item!==choice.value) : [...(Array.isArray(value) ? value : []),choice.value] : choice.value)} />
              {!!choice.description && <Text style={{color:color.secondary}}>{choice.description}</Text>}</View>
          })}</View>
            : <TextField accessibilityLabel={field.label} description={field.description} value={value===undefined ? '' : String(value)} editable={!fieldsLocked}
              onChangeText={value=>set(field.id,value)} maxLength={8192} />}
        {!field.required && value!==undefined && !fieldsLocked && <Button label={'Clear '+field.label} onPress={()=>set(field.id,undefined)} />}
      </View>
    })}
    {!!error && <Notice>{error}</Notice>}
    {request.kind==='form' && saved.current.failed && !answer && <>
      <Text style={{color:color.secondary}}>Your edits remain visible. Reloading replaces them with the saved draft.</Text>
      <Button label="Reload saved draft" disabled={locked || saving} onPress={()=>{setReady(false);setError('');setReload(value=>value+1)}} />
    </>}
    {request.kind==='form' && !answer && ready && !saved.current.failed && <Text accessibilityLiveRegion="polite" style={{color:color.muted}}>{saving ? 'Saving draft…' : saved.current.version ? 'Draft saved' : 'Review your answers before sending.'}</Text>}
    {answer ? <Text style={{color:color.secondary}}>{answer.action==='accept' ? request.kind==='link' ? 'Navigation consent recorded' : 'Answer submitted' : answer.action==='decline' ? 'Declined' : 'Cancelled'}</Text>
      : <View style={{flexDirection:'row',flexWrap:'wrap',gap:8}}>
        <Button primary label={request.kind==='link' ? 'Continue in browser' : request.kind==='terminal' ? 'Continue after sign-in' : 'Send answers'} disabled={fieldsLocked} onPress={()=>{void send('accept')}} />
        <Button label="Decline" disabled={locked} onPress={()=>{void send('decline')}} />
        <Button label="Cancel" disabled={locked} onPress={()=>{void send('cancel')}} />
      </View>}
  </View>
}
