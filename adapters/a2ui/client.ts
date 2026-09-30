import type {A2UISnapshot, Component} from './protocol.ts'
import type {dataModel} from './data.ts'
import type {Json} from '../../machine/memory/value.ts'

declare const berryUI: {
  pending():Promise<{requestId:string}[]>
  submit(name:string,input:Json,id:string):Promise<unknown>
  retry(id:string):Promise<unknown>
  inspect(id:string):Promise<{refused?:string;outcome?:{status:string;content:Json}}>
  acknowledge(id:string):Promise<void>
  readDraft(name:string):Promise<{version:number;value:Json}>
  writeDraft(name:string,version:number,value:Json):Promise<{version:number;value:Json}>
}

// Only this host-authored function becomes executable code. Authored protocol
// values enter via JSON and textContent, never source interpolation or innerHTML.
export function mountA2UI(initial:A2UISnapshot,data:ReturnType<typeof dataModel>) {
  let model=initial.data, busy=true, draftVersion=0, pendingId:string|undefined
  const components=new Map(initial.components.map(item=>[item.id,item]))
  const root=document.querySelector('#a2ui-root')!, status=document.querySelector('#a2ui-status')!
  const recovery=document.querySelector<HTMLButtonElement>('#a2ui-recover')!
  const bindings:(()=>void)[]=[]
  const buttons:HTMLButtonElement[]=[]
  const resolve=(value:Json|undefined):Json|undefined=>value && typeof value==='object' && !Array.isArray(value) && 'path' in value && typeof value.path==='string' ? data.lookup(model,value.path) : value
  const text=(value:Json|undefined):string=>{
    const result=resolve(value)
    if(result===undefined)return ''
    if(typeof result!=='string')throw Error('A2UI text binding requires a string')
    return result
  }
  const error=(value:unknown)=>{status.textContent=value instanceof Error ? value.message : String(value)}
  const refresh=()=>{for(const binding of bindings)binding();for(const button of buttons)button.disabled=busy || !!pendingId}
  const restorePending=async()=>{
    const pending=await berryUI.pending();pendingId=pending[0]?.requestId
    recovery.hidden=!pendingId;refresh()
  }
  const observe=async(id:string)=>{
    for(;;){
      const result=await berryUI.inspect(id)
      if(result.refused || result.outcome){
        status.textContent=result.refused ?? JSON.stringify(result.outcome)
        // Retention remains until explicit acknowledgement in Berry; the
        // generated view acknowledges only an actually displayed final result.
        await berryUI.acknowledge(id);return
      }
      status.textContent='Action accepted; waiting for its result…'
      await new Promise(resolve=>setTimeout(resolve,400))
    }
  }
  const deliver=async(item:Component)=>{
    if(busy || pendingId)return
    busy=true;refresh()
    try{
      const event=(item.action as {event:{name:string;context?:Record<string,Json>}}).event
      const context=Object.fromEntries(Object.entries(event.context??{}).map(([key,value])=>{
        const resolved=resolve(value)
        if(resolved===undefined)throw Error(`Action context is missing: ${key}`)
        return [key,resolved]
      }))
      const message={version:'v0.9.1',action:{name:event.name,surfaceId:initial.surfaceId,sourceComponentId:item.id,timestamp:new Date().toISOString(),context}}
      const metadata=initial.sendDataModel ? {a2uiClientDataModel:{surfaces:{[initial.surfaceId]:model}}} : {}
      const id=crypto.randomUUID()
      // UIOutbox retains the entire envelope, including timestamp and model,
      // before dispatch. Recovery reuses it instead of re-rendering an event.
      await berryUI.submit(event.name,{message,metadata},id)
      await observe(id)
    }catch(value){error(value)}finally{busy=false;await restorePending().catch(error)}
  }
  const node=(id:string):HTMLElement=>{
    const item=components.get(id)!
    let element:HTMLElement
    if(item.component==='Text'){
      element=document.createElement(['h1','h2','h3','h4','h5'].includes(String(item.variant)) ? String(item.variant) : 'span')
      bindings.push(()=>{element.textContent=text(item.text)})
    }else if(item.component==='TextField' || item.component==='CheckBox'){
      element=document.createElement('label');const label=document.createElement('span')
      const input=document.createElement(item.variant==='longText' ? 'textarea':'input')
      const path=(item.value as {path:string}).path
      if(input instanceof HTMLInputElement)input.type=item.component==='CheckBox' ? 'checkbox':'text'
      bindings.push(()=>{
        label.textContent=text(item.label)
        if(item.component==='CheckBox'){
          const value=resolve(item.value)
          if(value!==undefined && typeof value!=='boolean')throw Error('A2UI checkbox binding requires a boolean')
          ;(input as HTMLInputElement).checked=value===true
        }else input.value=text(item.value)
      })
      input.addEventListener('input',()=>{
        try{model=data.update(model,path,item.component==='CheckBox' ? (input as HTMLInputElement).checked : input.value);refresh()}catch(value){error(value)}
      })
      element.append(label,input)
    }else if(item.component==='ChoicePicker'){
      element=document.createElement('fieldset')
      const path=(item.value as {path:string}).path, options=item.options as {label:Json;value:string}[]
      for(const option of options){
        const label=document.createElement('label'), input=document.createElement('input'), caption=document.createElement('span')
        input.type=item.variant==='mutuallyExclusive' ? 'radio':'checkbox';input.name=item.id
        bindings.push(()=>{
          const value=resolve(item.value) ?? []
          if(!Array.isArray(value) || value.some(id=>typeof id!=='string' || !options.some(option=>option.value===id))
            || new Set(value).size!==value.length || item.variant==='mutuallyExclusive' && value.length>1)throw Error('A2UI choice binding is invalid')
          input.checked=value.includes(option.value);caption.textContent=text(option.label)
        })
        input.addEventListener('change',()=>{
          try{
            const previous=resolve(item.value) as string[]|undefined ?? []
            model=data.update(model,path,item.variant==='mutuallyExclusive' ? [option.value]
              : input.checked ? [...previous.filter(id=>id!==option.value),option.value] : previous.filter(id=>id!==option.value))
            refresh()
          }catch(value){error(value)}
        })
        label.append(input,caption);element.append(label)
      }
    }else if(item.component==='Button'){
      const button=document.createElement('button');element=button;button.type='button'
      button.className=String(item.variant??'default');buttons.push(button)
      button.addEventListener('click',()=>{void deliver(item)})
    }else if(item.component==='Divider')element=document.createElement('hr')
    else{element=document.createElement('div');element.className=item.component.toLowerCase()}
    element.dataset.componentId=id
    const children=item.children as string[]|undefined ?? (typeof item.child==='string' ? [item.child]:[])
    for(const child of children)element.append(node(child))
    return element
  }
  root.append(node('root'));refresh()
  recovery.addEventListener('click',()=>{
    if(!pendingId || busy)return
    const id=pendingId;busy=true;refresh()
    void berryUI.retry(id).then(()=>observe(id)).catch(error).finally(async()=>{busy=false;await restorePending().catch(error)})
  })
  document.querySelector('#a2ui-save-draft')!.addEventListener('click',()=>{
    void berryUI.writeDraft('a2ui-model',draftVersion,model).then(saved=>{draftVersion=saved.version;status.textContent='Draft saved'}).catch(error)
  })
  document.querySelector('#a2ui-load-draft')!.addEventListener('click',()=>{
    void berryUI.readDraft('a2ui-model').then(saved=>{
      draftVersion=saved.version
      if(saved.version){const previous=model;try{model=saved.value;refresh();status.textContent='Draft loaded'}catch(value){model=previous;refresh();throw value}}
      else status.textContent='No saved draft'
    }).catch(error)
  })
  void restorePending().then(()=>{busy=false;refresh()}).catch(error)
}
