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

type Response={before:string;after:string;complete:boolean;spec?:Json;renderer?:string;source?:SurfaceReference;unavailable?:string}

export function InlineUI({api,source,text,provisional,renderSurface,renderText,fallback}:{api:Api;source:OutputSource;text:string;provisional:boolean;renderSurface(source:SurfaceReference,index:number):ReactNode;renderText(text:string):ReactNode;fallback:ReactNode}){
  const [value,setValue]=useState<Response>(),[error,setError]=useState('')
  const [attempt,setAttempt]=useState(0)
  const latest=useRef(text);latest.current=text
  const {color}=useTheme()
  const unavailable=publicationUnavailable('json-render',formats,api.sameHost)
  useEffect(()=>{
    if(unavailable)return
    setError('')
    const controller=new AbortController()
    let timer:ReturnType<typeof setTimeout>|undefined,last:string|undefined
    const read=async()=>{
      try{
        if(last!==latest.current){
          last=latest.current
          const value=await api.resource('ui',controller.signal,{operation:'response',format:'json-render',...source}) as Response
          if(controller.signal.aborted)return
          setValue(value);setError('')
          if(value.complete)return
        }
      }catch(error){if(!controller.signal.aborted)setError(error instanceof Error?error.message:'Interface unavailable')}
      if(provisional && !controller.signal.aborted)timer=setTimeout(()=>void read(),250)
    }
    void read()
    return()=>{clearTimeout(timer);controller.abort()}
  },[api,source.executionId,source.recordId,provisional,unavailable,attempt])
  if(unavailable)return <View style={{gap:8}}><Text style={{color:color.secondary}}>{unavailable}</Text>{fallback}</View>
  if(error)return <View style={{gap:8}}>{fallback}<Text accessibilityRole="alert" style={{color:color.secondary}}>The interface could not be displayed. Retry loading it or ask the agent to show it again.</Text>
    <View style={{alignItems:'flex-start'}}><Button label="Retry interface" onPress={()=>setAttempt(value=>value+1)}/></View>
    <Details><Text selectable style={{color:color.secondary}}>{error}</Text></Details></View>
  return <View style={{width:'100%',gap:8}}>
    {!!value?.before && renderText(value.before)}
    {value?.unavailable ? <Text accessibilityLiveRegion="polite" style={{color:color.secondary}}>{value.unavailable}</Text> : value?.source ? renderSurface(value.source,0) : <>
      <Text style={{color:color.secondary}}>{provisional || !value ? 'Preparing interface… Controls become available when the response is complete.' : 'Incomplete interface. Controls are unavailable.'}</Text>
      {value?.spec && <View style={{width:'80%',alignSelf:'flex-start'}}><Preview api={api} spec={value.spec} {...(value.renderer?{renderer:value.renderer}:{})}/></View>}
    </>}
    {!!value?.after && renderText(value.after)}
  </View>
}
