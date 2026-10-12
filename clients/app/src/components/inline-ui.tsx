import {useEffect,useRef,useState,type ReactNode} from 'react'
import {Text,View} from 'react-native'
import type {Json} from '../../../../machine/memory/value.ts'
import type {SurfaceReference} from '../../../../machine/ui/content.ts'
import type {OutputSource} from '../../../../server/protocol.ts'
import type {Api} from '../../../shared/api.ts'
import {Preview} from '../platform/preview'
import {useTheme} from '../ui/theme.tsx'
import {publicationUnavailable} from '../presentation.ts'
import {formats} from '../platform/site-support'
import {Button} from '../ui/button.tsx'
import {Details} from '../ui/collection.tsx'
import {FeedContent,PresentationSlot} from './feed-entry.tsx'
import {logError} from '../../../../utils/log.ts'

type Response={before:string;after:string;complete:boolean;spec?:Json;renderer?:string;source?:SurfaceReference;unavailable?:string}

export function InlineUI({api,source,text,provisional,renderSurface,renderText}:{api:Api;source:OutputSource;text:string;provisional:boolean;renderSurface(source:SurfaceReference,index:number,onReady?:()=>void):ReactNode;renderText?(text:string):ReactNode}){
  const [value,setValue]=useState<Response>(),[error,setError]=useState('')
  const [attempt,setAttempt]=useState(0)
  const [ready,setReady]=useState(false)
  const latest=useRef(text);latest.current=text
  const refresh=useRef(()=>{})
  const {color}=useTheme()
  const unavailable=publicationUnavailable('json-render',formats,api.sameHost)
  useEffect(()=>{
    if(unavailable)return
    setError('')
    const controller=new AbortController()
    const log=api.log.scope('ui').with({executionId:source.executionId,valueId:source.recordId})
    let timer:ReturnType<typeof setTimeout>|undefined,last:string|undefined,reading=false,complete=false,phase=''
    const schedule=()=>{
      if(!controller.signal.aborted && !complete && !reading && !timer && last!==latest.current)
        timer=setTimeout(()=>{timer=undefined;void read()},250)
    }
    const read=async()=>{
      if(controller.signal.aborted || reading || complete)return
      reading=true
      last=latest.current
      const started=log.time()
      try{
        const value=await api.resource('ui',controller.signal,{operation:'response',format:'json-render',...source}) as Response
        if(controller.signal.aborted)return
        // Completion adds the admitted surface, retaining the last validated
        // preview until that surface has loaded and measured its content.
        setValue(previous=>({...previous,...value}));setError('');complete=value.complete
        const next=value.unavailable?'unavailable':value.source?'published':value.spec?'preview':'pending'
        if(next!==phase){
          phase=next
          log.emit(next==='unavailable'?'warn':'info','ui.response',{operation:'response',phase,
            outcome:next==='unavailable'?'refused':'completed',durationMs:log.elapsed(started),complete,
            ...(value.source?{valueId:value.source.surface,revision:value.source.revision}:{})})
        }
      }catch(error){if(!controller.signal.aborted){
        setError(error instanceof Error?error.message:'Interface unavailable')
        log.emit('warn','ui.response',{operation:'response',phase:'validation',outcome:'refused',durationMs:log.elapsed(started),...logError(error)})
      }}finally{reading=false;schedule()}
    }
    refresh.current=schedule
    void read()
    return()=>{refresh.current=()=>{};clearTimeout(timer);controller.abort()}
  },[api,source.executionId,source.recordId,provisional,unavailable,attempt])
  useEffect(()=>refresh.current(),[text])
  return <FeedContent gap={8}>
    {!!value?.before && renderText?.(value.before)}
    {!!unavailable && <Text style={{color:color.secondary}}>{unavailable}</Text>}
    <PresentationSlot ready={ready || !!value?.source && !value.spec} previous={<>
      {value?.spec ? <Preview api={api} spec={value.spec} {...(value.renderer?{renderer:value.renderer}:{})}/>
        : <Text style={{color:color.secondary}}>{provisional || !value ? 'Preparing interface… Controls become available when the response is complete.' : 'Incomplete interface. Controls are unavailable.'}</Text>}
    </>}>{value?.source && renderSurface(value.source,0,()=>setReady(true))}</PresentationSlot>
    {!!value?.unavailable && <Text accessibilityLiveRegion="polite" style={{color:color.secondary}}>{value.unavailable}</Text>}
    {!!error && <><Text accessibilityRole="alert" style={{color:color.secondary}}>The interface could not be displayed. Retry loading it or ask the agent to show it again.</Text>
      <View style={{alignItems:'flex-start'}}><Button label="Retry interface" onPress={()=>setAttempt(value=>value+1)}/></View>
      <Details><Text selectable style={{color:color.secondary}}>{error}</Text></Details></>}
    {!!value?.after && renderText?.(value.after)}
  </FeedContent>
}
