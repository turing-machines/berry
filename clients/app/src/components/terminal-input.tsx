import {Notice} from '../ui/notice.tsx'
import {useCallback, useEffect, useRef, useState} from 'react'
import {AppState, ScrollView, View} from 'react-native'
import {Text, TextInput} from '../ui/text.tsx'
import type {Api} from '../../../shared/api.ts'
import type {Json} from '../../../../machine/memory/value.ts'
import {isObject} from '../../../../utils/object.ts'
import {Button} from '../ui/button.tsx'
import {useStyle} from '../ui/style.tsx'
import {environment} from '../platform/environment'

// A human view of an existing terminal. Keystrokes bypass conversation input,
// draft storage and the model. A lost receipt never triggers another write.
export function TerminalInput({api, channel, use, enabled, completed}: {
  api:Api; channel:string; use:string; enabled:boolean; completed(value:boolean):void
}) {
  const {color, scaled, radius, font}=useStyle(), [screen,setScreen]=useState(''), [status,setStatus]=useState('Connecting…')
  const [text,setText]=useState(''), [error,setError]=useState(''), [controlling,setControlling]=useState(false), [busy,setBusy]=useState(false)
  const held=useRef<{token:string;sequence:number}|undefined>(undefined)
  const epoch=useRef(0), active=useRef(false), writing=useRef(false)
  const command=useCallback((command:Json,signal=AbortSignal.timeout(5000))=>api.resource(channel,signal,{use,command}),[api,channel,use])
  const release=useCallback(()=>{
    epoch.current++;const lease=held.current;held.current=undefined;setControlling(false);setText('')
    if(lease)void command({operation:'release',token:lease.token}).catch(()=>{})
  },[command])
  useEffect(()=>{
    active.current=enabled;completed(false)
    if(!enabled){release();return}
    const lifetime=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined
    const observe=async()=>{
      try {
        const value=await command({operation:'read'},AbortSignal.any([lifetime.signal,AbortSignal.timeout(5000)]))
        if(lifetime.signal.aborted)return
        if(!isObject(value) || !isObject(value.screen) || !Array.isArray(value.screen.lines)
          || value.screen.lines.length>80 || value.screen.lines.some(line=>typeof line!=='string' || line.length>4096))throw new Error('Terminal screen is unavailable')
        setScreen(value.screen.lines.join('\n'))
        const done=value.state==='exited' && value.exitCode===0 && !value.timedOut && !value.truncated && !value.reason
        completed(done)
        setStatus(value.state==='running' ? 'Sign in using the agent’s terminal' : done ? 'Sign-in process finished. Continue below.' : 'The sign-in process did not finish successfully.')
        if(value.state!=='running')release()
        if(held.current)await command({operation:'renew',token:held.current.token},AbortSignal.any([lifetime.signal,AbortSignal.timeout(5000)]))
      } catch(cause) {if(!lifetime.signal.aborted){completed(false);release();setError(cause instanceof Error ? cause.message : 'Terminal connection interrupted')}}
      if(!lifetime.signal.aborted)timer=setTimeout(()=>{void observe()},1000)
    }
    void observe()
    const subscription=AppState.addEventListener('change',state=>{if(state!=='active')release()})
    return()=>{active.current=false;lifetime.abort();clearTimeout(timer);subscription.remove();release()}
  },[enabled,command,release,completed])
  const claim=async()=>{
    if(!active.current || writing.current || held.current)return
    const opening=++epoch.current;setBusy(true);setError('')
    try {
      const result=await command({operation:'claim',client:environment.identity()})
      if(!isObject(result) || typeof result.token!=='string' || !Number.isSafeInteger(result.sequence))throw new Error('Terminal input lease was not confirmed')
      if(opening!==epoch.current || !active.current){void command({operation:'release',token:result.token}).catch(()=>{});return}
      held.current={token:result.token,sequence:Number(result.sequence)};setControlling(true)
    } catch(cause){setError(cause instanceof Error ? cause.message : 'Cannot take terminal control')}
    finally{setBusy(false)}
  }
  const write=async(chars:string)=>{
    const lease=held.current
    if(!lease || !active.current || writing.current || !chars)return
    writing.current=true;setBusy(true);setText('');setError('')
    try{await command({operation:'write',token:lease.token,sequence:++lease.sequence,chars})}
    catch{release();setError('Input delivery is unconfirmed. It was not repeated. Inspect the screen before taking control again.')}
    finally{writing.current=false;setBusy(false)}
  }
  return <View style={{gap:scaled(8)}}>
    <Text accessibilityLiveRegion="polite" style={{color:color.secondary}}>{status}</Text>
    <ScrollView horizontal style={{maxHeight:scaled(360),backgroundColor:color.ground,borderRadius:radius(8)}}>
      <ScrollView style={{maxHeight:scaled(360)}}><Text selectable accessibilityLabel="Sign-in terminal" style={{fontFamily:font.mono,fontSize:scaled(12),color:color.ink,padding:scaled(12)}}>{screen}</Text></ScrollView>
    </ScrollView>
    {!!error && <Notice>{error}</Notice>}
    <Text style={{color:color.secondary}}>Input goes directly to this terminal. It is not saved as a chat message or a form draft.</Text>
    {!controlling ? <Button label="Take terminal control" disabled={!enabled || busy} onPress={()=>{void claim()}} /> : <>
      <TextInput accessibilityLabel="Terminal input" secureTextEntry autoComplete="off" autoCorrect={false} autoCapitalize="none" value={text}
        onChangeText={setText} editable={!busy} maxLength={8192} onSubmitEditing={()=>{void write(text+'\r')}}
        style={{color:color.ink,borderWidth:1,borderColor:color.border,borderRadius:radius(8),padding:scaled(10)}} />
      <View style={{flexDirection:'row',flexWrap:'wrap',gap:scaled(6)}}>
        <Button label="Send to terminal" disabled={busy} onPress={()=>{void write(text+'\r')}} />
        {[['↑','\u001b[A'],['↓','\u001b[B'],['Tab','\t'],['Enter','\r'],['Escape','\u001b']].map(([label,chars])=>
          <Button key={label} label={label!} disabled={busy} onPress={()=>{void write(chars!)}} />)}
        <Button label="Release control" onPress={release} />
      </View>
    </>}
  </View>
}
