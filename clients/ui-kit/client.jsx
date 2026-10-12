import React from 'react'
import {createRoot} from 'react-dom/client'
import {Renderer,JSONUIProvider,createStateStore,defineRegistry} from '@json-render/react'
import {defineCatalog,getByPath} from '@json-render/core'
import {schema} from '@json-render/react/schema'
import {shadcnComponents} from '@json-render/shadcn'
import {componentDefinitions} from './catalog.mjs'
import {ReferenceChip} from '../app/src/ui/reference-chip.tsx'
import {ConversationAccess} from '../shared/conversation-access.ts'
import {DelegationDetails,DelegationSummary} from '../app/src/components/delegation.tsx'

function Reference({props}){
  const [error,setError]=React.useState('')
  const {title,detail,reference}=props
  return <div><ReferenceChip title={title} detail={detail} testID="catalog-reference"
    color={{border:'var(--berry-border)',fill:'var(--berry-muted)',panel:'var(--berry-card)',ink:'var(--berry-foreground)',secondary:'var(--berry-muted-foreground)',muted:'var(--berry-muted-foreground)'}}
    hint="Open work workspace"
    onOpen={()=>{void berryUI.openReference(reference).then(()=>setError('')).catch(error=>setError(error.message))}} />
    {error && <p role="alert">{error}</p>}</div>
}

function AgentPermissions({props}){
  const color={ink:'var(--berry-foreground)',secondary:'var(--berry-muted-foreground)'}
  const preview=document.documentElement.dataset.preview==='true'
  const access=React.useMemo(()=>new ConversationAccess({
    read:()=>berryUI.conversationSettings(),
    select:(version,permissions)=>berryUI.configureConversation(version,permissions),
  }),[])
  const {settings,pending:pendingPermissions,busy,error}=React.useSyncExternalStore(access.subscribe,access.snapshot)
  React.useEffect(()=>preview?undefined:access.open(),[access,preview])
  const [search,setSearch]=React.useState('')
  const selected=pendingPermissions ?? settings?.permissions ?? []
  const choice=tool=><div key={tool.id} className="access-choice" data-selected={selected.includes(tool.id)}>
    <label className="access-choice-label">
      <input type="checkbox" aria-label={tool.title || tool.id} checked={selected.includes(tool.id)}
        disabled={!!error || !tool.available && !settings.permissions.includes(tool.id)} onChange={event=>void access.choose(tool.id,event.target.checked)}/>
      <span className="access-choice-title">{tool.title || tool.id}</span>
      <span className="access-choice-state">{selected.includes(tool.id) ? 'Allowed' : 'Not allowed'}</span>
    </label>
    {!tool.available && <p className="access-unavailable">{tool.reason || 'Unavailable on this machine'}</p>}
    <details className="access-tool-details"><summary>About this tool</summary>
      <div className="access-tool-description"><p>{tool.description}</p>
        <DelegationSummary item={tool} color={color}/><DelegationDetails item={tool} color={color}/></div>
    </details>
  </div>
  const suggested=[...new Set(props.suggestedTools)].flatMap(id=>settings?.choices.filter(tool=>tool.id===id) ?? [])
    <p className="access-status">Доступ агента · все инстансы</p>
  const other=settings?.choices.filter(tool=>!props.suggestedTools.includes(tool.id)) ?? []
  const query=search.trim().toLocaleLowerCase()
  const matching=other.filter(tool=>[tool.title,tool.description,tool.id].some(text=>text?.toLocaleLowerCase().includes(query)))
  return <section aria-label="Agent Tool access" className="access-card">
    <header className="access-heading">
      <span className="access-icon" aria-hidden="true"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3 4 6v6c0 5 8 9 8 9s8-4 8-9V6z"/><path d="m8.5 12 2.5 2.5 4.5-5"/></svg></span>
      <div><h2>Tools for this task</h2><p>Choose what this conversation can use</p></div>
    </header>
    <p className="access-reason">{props.reason}</p>
    {preview ? <p className="access-status">Choose access when this response finishes.</p> : <>
      {!settings && !error && <p role="status" className="access-status">Loading your choices…</p>}
          <p>Права общие для всех прошлых, текущих и будущих инстансов агента. Уже выполняющиеся вызовы сохраняют принятые права.</p>
      {settings && <>
        <fieldset disabled={busy} className="access-suggestions">
          <legend>Suggested for this task</legend>
          {suggested.map(choice)}
          {!suggested.length && <p className="access-empty">No specific tools suggested. You can choose from other tools below.</p>}
        </fieldset>
        {props.suggestedTools.some(id=>!settings.choices.some(tool=>tool.id===id)) && <p className="access-unavailable">Some suggested tools are no longer available.</p>}
        {!!other.length && <details className="access-other">
          <summary>Other tools <span>{other.length}</span></summary>
          {other.length>6 && <input className="access-search" type="search" aria-label="Search other tools" placeholder="Search tools" value={search} onChange={event=>setSearch(event.target.value)}/>}
          <fieldset disabled={busy} className="access-other-list" aria-label="Other tools">
            {matching.map(choice)}{!matching.length && <p className="access-empty">No matching tools</p>}
          </fieldset>
        </details>}
        <div className="access-footer"><span>Only for this conversation</span>
          <span role="status">{busy ? 'Saving…' : settings.status==='pending' ? 'Saved · applies after this response'
            : settings.status==='unavailable' ? settings.reason || 'Some access is unavailable' : 'Saved'}</span>
        </div>
      </>}
      {error && <div role="alert" className="access-error"><p>{error}</p><button type="button" disabled={busy} onClick={()=>void access.refresh()}>Refresh access</button></div>}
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
