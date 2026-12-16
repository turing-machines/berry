import type {Value} from '../../runtime/memory/value.ts'
import {lookup, pointer} from './data.ts'

export const catalogId = 'urn:berry:a2ui:forms:1'
export type Component = Readonly<{id:string;component:string;[key:string]:Value}>
export type A2UISnapshot = Readonly<{catalogId:string;surfaceId:string;sendDataModel:boolean;components:readonly Component[];data:Value}>
const object = (value: unknown): value is Record<string,Value> => !!value && typeof value==='object' && !Array.isArray(value)

export function validateForms(snapshot:A2UISnapshot):void {
    if (!snapshot || typeof snapshot.catalogId !== 'string' || typeof snapshot.surfaceId !== 'string' || !snapshot.surfaceId
      || typeof snapshot.sendDataModel !== 'boolean' || !Array.isArray(snapshot.components) || snapshot.components.length > 256)
      throw new Error('Invalid A2UI forms snapshot')
    const components=new Map(snapshot.components.map(item=>[item.id,item]))
    let visited=0
    const visit=(id:string,ancestors:readonly string[],inButton=false):void=>{
      if (++visited>1024 || ancestors.length>=32) throw new Error('A2UI rendered tree exceeds its bounds')
      if (ancestors.includes(id)) throw new Error('A2UI component cycle')
      const item=components.get(id)
      if (!item || typeof item.component !== 'string') throw new Error(`A2UI document has an unresolved component: ${id}`)
      if (inButton && item.component!=='Text') throw new Error('This catalog permits only Text inside Button')
      for (const value of Object.values(item)) if (object(value) && typeof value.path==='string') pointer(value.path)
      for (const field of ['text','label','value']) {
        const value=item[field]
        if (value===undefined) continue
        const resolved=object(value) && typeof value.path==='string' ? lookup(snapshot.data,value.path) : value
        if (item.component==='ChoicePicker' && field==='value') {
          const options=item.options as {value:string}[], ids=options.map(option=>option.value)
          if (new Set(ids).size!==ids.length || resolved!==undefined && (!Array.isArray(resolved)
            || resolved.some(id=>typeof id!=='string' || !ids.includes(id)) || new Set(resolved).size!==resolved.length
            || item.variant==='mutuallyExclusive' && resolved.length>1)) throw new Error('A2UI choice binding is invalid')
          continue
        }
        if (resolved!==undefined && typeof resolved!==(item.component==='CheckBox' && field==='value' ? 'boolean' : 'string')) throw new Error(`A2UI ${item.id}.${field} has an incompatible data binding`)
      }
      const children=item.children as readonly string[] | undefined ?? (typeof item.child==='string' ? [item.child] : [])
      for (const child of children) visit(child,[...ancestors,id],inButton || item.component==='Button')
      if (item.component==='Button') {
        const event=(item.action as {event:{context?:Record<string,Value>}}).event
        for (const value of Object.values(event.context ?? {})) if (object(value) && typeof value.path==='string') pointer(value.path)
      }
    }
    visit('root',[])
}
