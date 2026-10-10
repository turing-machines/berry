import {useEffect,useRef,useState} from 'react'
import type {Json} from '../../../../machine/memory/value.ts'
import type {Api} from '../../../shared/api.ts'
import {uiHeight,useUIAppearance} from '../ui-appearance.ts'
import {publicationUnavailable,siteUnavailable} from '../presentation.ts'
import {formats} from './site-support.ts'
import {record} from '../../../../server/protocol.ts'

// Opaque origin, no action bridge. A preview cannot read storage or execute an
// action, even if a patch already contains a valid-looking submit binding.
export function Preview({api,spec,renderer}:{api:Api;spec:Json;renderer?:string}){
  const frame=useRef<HTMLIFrameElement>(null),latest=useRef(spec)
  latest.current=spec
  const appearance=useUIAppearance(true)
  const [url,setURL]=useState(''),[height,setHeight]=useState(180),[error,setError]=useState('')
  const unavailable=publicationUnavailable('json-render',formats,api.sameHost)
  const send=()=>{
    frame.current?.contentWindow?.postMessage({protocol:'berry.ui.context/1',appearance},'*')
    frame.current?.contentWindow?.postMessage({protocol:'berry.ui.preview/1',spec:latest.current},'*')
  }
  useEffect(()=>{
    const controller=new AbortController()
    setURL('');setError('')
    if(unavailable)return
    void api.resource('ui',controller.signal,{operation:'preview_template',format:'json-render',...(renderer?{renderer}:{})}).then(value=>{
      const {url}=record(value,'interface preview')
      if(typeof url!=='string')throw new Error('Interface preview address is unavailable.')
      const reason=siteUnavailable(url,api.sameHost)
      if(reason)throw new Error(reason)
      if(!controller.signal.aborted)setURL(url)
    }).catch(error=>{if(!controller.signal.aborted)setError(error instanceof Error?error.message:'Preview unavailable')})
    return()=>controller.abort()
  },[api,unavailable,renderer])
  useEffect(send,[spec,appearance])
  useEffect(()=>{
    const resize=(event:MessageEvent)=>{
      if(event.source===frame.current?.contentWindow && event.origin==='null' && event.data?.protocol==='berry.ui.resize/1' && Number.isFinite(event.data.height))setHeight(uiHeight(event.data.height))
    }
    window.addEventListener('message',resize)
    return()=>window.removeEventListener('message',resize)
  },[])
  return <>{(unavailable || error) && <p role="alert">{unavailable || error}</p>}{!unavailable && url && <iframe title="Interface preview" ref={frame} src={url} referrerPolicy="no-referrer" sandbox="allow-scripts" onLoad={send} style={{width:'100%',height,border:0,display:'block',background:'transparent'}}/>}</>
}
