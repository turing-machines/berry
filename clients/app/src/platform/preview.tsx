import {useEffect,useRef,useState} from 'react'
import type {Json} from '../../../../machine/memory/value.ts'
import type {Api} from '../../../shared/api.ts'
import {uiHeight,useUIAppearance} from '../ui-appearance.ts'

// Opaque origin, no action bridge. A preview cannot read storage or execute an
// action, even if a patch already contains a valid-looking submit binding.
export function Preview({api,spec}:{api:Api;spec:Json}){
  const frame=useRef<HTMLIFrameElement>(null),latest=useRef(spec)
  latest.current=spec
  const appearance=useUIAppearance(true)
  const [url,setURL]=useState(''),[height,setHeight]=useState(180),[error,setError]=useState('')
  const send=()=>{
    frame.current?.contentWindow?.postMessage({protocol:'berry.ui.context/1',appearance},'*')
    frame.current?.contentWindow?.postMessage({protocol:'berry.ui.preview/1',spec:latest.current},'*')
  }
  useEffect(()=>{
    const controller=new AbortController()
    void api.resource('ui',controller.signal,{operation:'preview_template',format:'json-render'}).then(value=>{
      if(!controller.signal.aborted)setURL((value as {url:string}).url)
    }).catch(error=>{if(!controller.signal.aborted)setError(error instanceof Error?error.message:'Preview unavailable')})
    return()=>controller.abort()
  },[api])
  useEffect(send,[spec,appearance])
  useEffect(()=>{
    const resize=(event:MessageEvent)=>{
      if(event.source===frame.current?.contentWindow && event.origin==='null' && event.data?.protocol==='berry.ui.resize/1' && Number.isFinite(event.data.height))setHeight(uiHeight(event.data.height))
    }
    window.addEventListener('message',resize)
    return()=>window.removeEventListener('message',resize)
  },[])
  return <>{error && <p role="alert">{error}</p>}{url && <iframe title="Interface preview" ref={frame} src={url} referrerPolicy="no-referrer" sandbox="allow-scripts" onLoad={send} style={{width:'100%',height,border:0,display:'block',background:'transparent'}}/>}</>
}
