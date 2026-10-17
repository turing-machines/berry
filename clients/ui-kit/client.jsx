import React from 'react'
import {createRoot} from 'react-dom/client'
import {Renderer,JSONUIProvider,createStateStore,defineRegistry} from '@json-render/react'
import {defineCatalog,getByPath} from '@json-render/core'
import {schema} from '@json-render/react/schema'
import {shadcnComponents} from '@json-render/shadcn'
import {componentDefinitions} from './catalog.mjs'
import {ReferenceChip} from '../app/src/ui/reference-chip.tsx'

// A referenced instance shows its current state, read again while it works.
const states={working:'Working',ready:'Ready',done:'Done',failed:'Failed',stopped:'Stopped',unknown:'Interrupted'}
function Reference({props}){
  const [error,setError]=React.useState(''),[state,setState]=React.useState(null)
  const {title,detail,reference}=props
  const key=JSON.stringify(reference)
  React.useEffect(()=>{
    if(!reference || reference.kind==='file')return
    let active=true,timer
    const read=()=>{
      clearTimeout(timer)
      if(document.visibilityState!=='visible')return
      berryUI.describeReference(reference).then(value=>{
        if(!active)return
        setState(value.status)
        if(value.status==='working')timer=setTimeout(read,4000)
      }).catch(()=>{})
    }
    read()
    document.addEventListener('visibilitychange',read)
    return ()=>{active=false;clearTimeout(timer);document.removeEventListener('visibilitychange',read)}
  },[key])
  return <div><ReferenceChip title={title} detail={detail} status={state?states[state]:undefined} testID="catalog-reference"
    look={look}
    hint="Open work workspace"
    onOpen={()=>{void berryUI.openReference(reference).then(()=>setError('')).catch(error=>setError(error.message))}} />
    {error && <p role="alert">{error}</p>}</div>
}

// The host's style reaches this document as CSS variables (berry.ui.context/1).
const look={scaled:value=>value,radius:value=>`calc(${value}px * var(--berry-radius, 1))`,
  font:{weight:Object.fromEntries([['normal',400],['medium',500],['semibold',600],['bold',700]].map(([weight,base])=>[weight,`var(--berry-font-weight-${weight}, ${base})`]))},
  color:{border:'var(--berry-border)',fill:'var(--berry-muted)',panel:'var(--berry-card)',ink:'var(--berry-foreground)',secondary:'var(--berry-muted-foreground)',muted:'var(--berry-muted-foreground)'}}

// This code is installed by the host. The model supplies only a validated spec.
const {registry}=defineRegistry(defineCatalog(schema,{components:componentDefinitions,actions:{}}),{components:{...shadcnComponents,ReferenceChip:Reference}})
if(document.documentElement.dataset.preview==='true'){
  const root=createRoot(document.getElementById('ui-root'))
  addEventListener('message',event=>{
    if(event.source!==parent || event.data?.protocol!=='berry.ui.preview/1')return
    const spec=event.data.spec
    root.render(<JSONUIProvider registry={registry} store={createStateStore(spec.state)} handlers={{}} navigate={()=>{}}>
      <Renderer spec={spec} registry={registry}/>
    </JSONUIProvider>)
  })
}else{
const spec=JSON.parse(document.getElementById('ui-spec').textContent)
const store=createStateStore(spec.state)
const status=document.getElementById('ui-status'), recover=document.getElementById('ui-recover')
let busy=false,ready=false,pendingId,restoring=false,active=true
addEventListener('pagehide',()=>{active=false})
const error=value=>{status.textContent=value instanceof Error ? value.message : String(value)}
function validateState(value){
  if(!value || typeof value!=='object' || Array.isArray(value) || JSON.stringify(value).length>262144)throw Error('Invalid catalog draft')
  for(const element of Object.values(spec.elements))for(const [name,prop] of Object.entries(element.props)){
    if(prop && typeof prop==='object' && ('$state' in prop || '$bindState' in prop)){
      const schema=componentDefinitions[element.type].props.shape[name]
      if(!schema.safeParse(getByPath(value,prop.$state ?? prop.$bindState)).success)throw Error('Draft does not match the component bindings')
    }
  }
}
const refresh=()=>{
  document.getElementById('ui-root').inert=!ready || busy || !!pendingId
  recover.hidden=!pendingId;recover.disabled=busy
}
async function pending(){pendingId=(await berryUI.pending())[0]?.requestId;refresh()}
async function observe(id){
  const until=performance.now()+60000
  while(active && performance.now()<until){
    const result=await berryUI.inspect(id)
    if(result.refused || result.outcome){
      status.textContent=result.refused ?? (result.outcome.status==='completed' ? 'Action completed.'
        : result.outcome.status==='unknown' ? 'The action outcome is unconfirmed. See Activity.' : 'The action failed. See Activity.')
      await berryUI.acknowledge(id)
      return
    }
    status.textContent='Action accepted; waiting for its result…'
    await new Promise(resolve=>setTimeout(resolve,400))
  }
  status.textContent='The action is still pending. Recover its result to continue.'
}
async function submit(params){
  if(!ready || busy || pendingId)return
  busy=true;refresh()
  try{
    const id=crypto.randomUUID()
    await berryUI.submit(params.action,params.input,id)
    await observe(id)
  }catch(value){error(value)}finally{busy=false;await pending().catch(error)}
}
createRoot(document.getElementById('ui-root')).render(
  <JSONUIProvider registry={registry} store={store} handlers={{submit}} navigate={()=>{throw Error('Navigation is not supported by this catalog profile')}}>
    <Renderer spec={spec} registry={registry}/>
  </JSONUIProvider>
)
recover.addEventListener('click',()=>{
  if(!pendingId || busy)return
  const id=pendingId;busy=true;refresh()
  void berryUI.retry(id).then(()=>observe(id)).catch(error).finally(async()=>{busy=false;await pending().catch(error)})
})
document.getElementById('ui-save-draft').addEventListener('click',()=>{
  void berryUI.saveDraft('catalog-state',store.getSnapshot()).then(()=>{status.textContent='Draft saved'}).catch(error)
})
async function loadDraft(){
  const saved=await berryUI.readDraft('catalog-state')
  restoring=true
  try{
    if(saved.version){
      validateState(saved.value)
      const updates=Object.fromEntries([...new Set([...Object.keys(store.getSnapshot()),...Object.keys(saved.value)])].map(key=>['/'+key.replaceAll('~','~0').replaceAll('/','~1'),saved.value[key]]))
      store.update(updates)
    }
  }finally{restoring=false}
}
document.getElementById('ui-load-draft').addEventListener('click',()=>{
  void loadDraft().then(()=>{status.textContent='Draft loaded'}).catch(error)
})
// Bound form state belongs to the publication draft, not the iframe lifetime.
// Each edit is handed to the host immediately; virtual disposal cannot discard
// the last queued edit. Loading never invokes authored actions or inference.
store.subscribe(()=>{
  if(ready && !restoring)void berryUI.saveDraft('catalog-state',store.getSnapshot()).catch(error)
})
void Promise.all([pending(),loadDraft()]).then(()=>{ready=true;refresh()}).catch(error)
}
