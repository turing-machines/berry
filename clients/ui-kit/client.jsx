import React from 'react'
import {createRoot} from 'react-dom/client'
import {Renderer,JSONUIProvider,createStateStore,defineRegistry} from '@json-render/react'
import {defineCatalog,getByPath} from '@json-render/core'
import {schema} from '@json-render/react/schema'
import {shadcnComponents} from '@json-render/shadcn'
import {componentDefinitions} from './catalog.mjs'
import {ReferenceChip} from '../app/src/components/reference-chip.tsx'

function Reference({props}){
  const [error,setError]=React.useState('')
  const {title,detail,reference}=props
  return <div><ReferenceChip title={title} detail={detail} testID="catalog-reference"
    color={{border:'var(--berry-border)',fill:'var(--berry-muted)',panel:'var(--berry-card)',ink:'var(--berry-foreground)',secondary:'var(--berry-muted-foreground)',muted:'var(--berry-muted-foreground)'}}
    hint={reference.kind==='file'?'Open file preview':'Open work workspace'}
    onOpen={()=>{void berryUI.openReference(reference).then(()=>setError('')).catch(error=>setError(error.message))}} />
    {error && <p role="alert">{error}</p>}</div>
}

function AgentPermissions({props}){
  const preview=document.documentElement.dataset.preview==='true'
  const [settings,setSettings]=React.useState()
  const [pendingPermissions,setPendingPermissions]=React.useState()
  const [busy,setBusy]=React.useState(false),[error,setError]=React.useState('')
  const [attempt,setAttempt]=React.useState(0)
  React.useEffect(()=>{
    if(preview)return
    let active=true,timer
    const read=()=>{void berryUI.conversationSettings().then(value=>{
      if(!active)return
      setSettings(value);setError('')
      if(value.status==='pending')timer=setTimeout(read,1000)
    }).catch(error=>{if(active)setError(error.message)})}
    read()
    return()=>{active=false;clearTimeout(timer)}
  },[preview,attempt])
  const submit=async permissions=>{
    if(!settings || busy)return
    setBusy(true);setPendingPermissions(permissions);setError('')
    try{setSettings(await berryUI.configureConversation(settings.version,permissions));setAttempt(value=>value+1)}
    catch(error){setError(error.message+' Read current access before applying again.')}
    finally{setPendingPermissions(undefined);setBusy(false)}
  }
  const choice=tool=><div key={tool.id} className="rounded-md border p-3 space-y-1">
    <label className="flex items-center gap-2">
      <input type="checkbox" aria-label={tool.title || tool.id} checked={(pendingPermissions ?? settings.permissions).includes(tool.id)}
        disabled={!tool.available && !settings.permissions.includes(tool.id)} onChange={event=>void submit(event.target.checked ? [...settings.permissions,tool.id] : settings.permissions.filter(id=>id!==tool.id))}/>
      <span className="font-medium">{tool.title || tool.id}</span>
      {props.suggestedTools.includes(tool.id) && <span className="text-xs text-muted-foreground">Suggested for this task</span>}
    </label>
    {!tool.available && <p className="text-sm">{tool.reason || 'Unavailable on this machine'}</p>}
    <details className="text-sm text-muted-foreground"><summary>What this tool can do</summary><p className="break-words pt-2">{tool.description}</p></details>
  </div>
  const suggested=settings?.choices.filter(tool=>props.suggestedTools.includes(tool.id)) ?? []
  const other=settings?.choices.filter(tool=>!props.suggestedTools.includes(tool.id)) ?? []
  return <section aria-label="Conversation Tool access" className="rounded-xl border p-4 space-y-3">
    <div className="font-semibold">Tool access{settings ? ` · ${settings.title}` : ''}</div>
    <p className="text-sm">{props.reason}</p>
    {preview ? <p className="text-sm text-muted-foreground">Choose access when this response finishes.</p> : <>
      {!settings && !error && <p role="status">Loading current access…</p>}
      {settings && <>
        <p className="text-sm text-muted-foreground">Changes apply to this conversation. Existing work and messages stay here.</p>
        <fieldset disabled={busy} className="max-h-80 overflow-auto space-y-2">
          {suggested.map(choice)}
          {!!other.length && <details><summary className="text-sm">Other tools ({other.length})</summary><div className="space-y-2 pt-2">{other.map(choice)}</div></details>}
        </fieldset>
        {props.suggestedTools.some(id=>!settings.choices.some(tool=>tool.id===id)) && <p className="text-sm">Some suggested Tools are not available to this agent on this machine.</p>}
        <p role="status" className="text-sm">{busy ? 'Applying access…' : settings.status==='pending' ? 'Saved. Applies after the current response finishes.'
          : settings.status==='unavailable' ? settings.reason || 'Selected access is unavailable.' : 'Current access is applied.'}</p>
      </>}
      {error && <div role="alert"><p>{error}</p><button type="button" disabled={busy} onClick={()=>setAttempt(value=>value+1)}>Read current access</button></div>}
    </>}
  </section>
}

// This code is installed by the host. The model supplies only a validated spec.
const {registry}=defineRegistry(defineCatalog(schema,{components:componentDefinitions,actions:{}}),{components:{...shadcnComponents,ReferenceChip:Reference,AgentPermissions}})
if(document.documentElement.dataset.preview==='true'){
  const root=createRoot(document.getElementById('ui-root'))
  addEventListener('message',event=>{
    if(event.source!==parent || event.data?.protocol!=='berry.ui.preview/1')return
    const spec=event.data.spec
    root.render(<JSONUIProvider key={JSON.stringify(spec)} registry={registry} initialState={spec.state} handlers={{}} navigate={()=>{}}>
      <Renderer spec={spec} registry={registry}/>
    </JSONUIProvider>)
  })
}else{
const spec=JSON.parse(document.getElementById('ui-spec').textContent)
const store=createStateStore(spec.state)
const status=document.getElementById('ui-status'), recover=document.getElementById('ui-recover')
let busy=false,ready=false,pendingId,draftVersion=0,active=true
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
  void berryUI.writeDraft('catalog-state',draftVersion,store.getSnapshot()).then(saved=>{draftVersion=saved.version;status.textContent='Draft saved'}).catch(error)
})
document.getElementById('ui-load-draft').addEventListener('click',()=>{
  void berryUI.readDraft('catalog-state').then(saved=>{
    draftVersion=saved.version
    if(saved.version){
      validateState(saved.value)
      const updates=Object.fromEntries([...new Set([...Object.keys(store.getSnapshot()),...Object.keys(saved.value)])].map(key=>['/'+key.replaceAll('~','~0').replaceAll('/','~1'),saved.value[key]]))
      store.update(updates);status.textContent='Draft loaded'
    }else status.textContent='No saved draft'
  }).catch(error)
})
void pending().then(()=>{ready=true;refresh()}).catch(error)
}
