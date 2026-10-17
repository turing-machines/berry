import {useEffect,useRef,useState,type ReactNode} from 'react'
import {Text} from '../ui/text.tsx'
import type {Json} from '../../../../machine/memory/value.ts'
import type {SurfaceReference} from '../../../../machine/ui/content.ts'
import type {OutputSource} from '../../../../server/protocol.ts'
import type {Api} from '../../../shared/api.ts'
import {Preview} from '../platform/preview'
import {useStyle} from '../ui/style.tsx'
import {publicationUnavailable} from '../presentation.ts'
import {formats} from '../platform/site-support'
import {FeedContent,PresentationSlot} from './feed-entry.tsx'
import {logError} from '../../../../utils/log.ts'

type Response={before:string;after:string;complete:boolean;spec?:Json;renderer?:string;source?:SurfaceReference}

export function InlineUI({api,source,text,provisional,renderSurface,renderText}:{api:Api;source:OutputSource;text:string;provisional:boolean;renderSurface(source:SurfaceReference,index:number,onReady?:()=>void):ReactNode;renderText?(text:string):ReactNode}){
  const [value,setValue]=useState<Response>()
  const [ready,setReady]=useState(false)
  const latest=useRef(text);latest.current=text
  const refresh=useRef(()=>{})
  const {color}=useStyle()
  const unavailable=publicationUnavailable('json-render',formats,api.sameHost)
  useEffect(()=>{
    if(unavailable)return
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
        setValue(previous=>({...previous,...value}));complete=value.complete
        const next=value.source?'published':value.spec?'preview':'pending'
        if(next!==phase){
          phase=next
          log.emit('info','ui.response',{operation:'response',phase,outcome:'completed',durationMs:log.elapsed(started),complete,
            ...(value.source?{valueId:value.source.surface,revision:value.source.revision}:{})})
        }
      }catch(error){if(!controller.signal.aborted){
        // The record's text stays; the failure belongs in the log, not the feed.
        log.emit('warn','ui.response',{operation:'response',phase:'validation',outcome:'refused',durationMs:log.elapsed(started),...logError(error)})
      }}finally{reading=false;schedule()}
    }
    refresh.current=schedule
    void read()
    return()=>{refresh.current=()=>{};clearTimeout(timer);controller.abort()}
  },[api,source.executionId,source.recordId,provisional,unavailable])
  useEffect(()=>refresh.current(),[text])
  return <FeedContent gap={8}>
    {!!value?.before && renderText?.(value.before)}
    {!!unavailable && <Text style={{color:color.secondary}}>{unavailable}</Text>}
    <PresentationSlot ready={ready || !!value?.source && !value.spec} previous={<>
      {value?.spec ? <Preview api={api} spec={value.spec} {...(value.renderer?{renderer:value.renderer}:{})}/>
        : provisional && <Text style={{color:color.secondary}}>Preparing interface…</Text>}
    </>}>{value?.source && renderSurface(value.source,0,()=>setReady(true))}</PresentationSlot>
    {!!value?.after && renderText?.(value.after)}
  </FeedContent>
}
