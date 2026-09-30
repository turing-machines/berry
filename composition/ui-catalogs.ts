import {Content} from '../machine/content.ts'
import {Memory, reference} from '../machine/memory/memory.ts'
import {address, type Json} from '../machine/memory/value.ts'

// A catalog is documentation for one installed renderer, not executable code
// supplied by the model. The renderer remains responsible for admission.
export type UICatalog = Readonly<{
  id: string
  version: string
  title: string
  instructions: string
  schema: Json
  components: Readonly<Record<string, Json>>
}>

export function uiCatalogContent(renderers: readonly Readonly<{format:string;version:string;catalogs?:readonly UICatalog[]}>[]): Content {
  const memory=new Memory(), identities=new Set<string>()
  const formats=renderers.map(renderer=>({format:renderer.format,version:renderer.version,
    catalogs:(renderer.catalogs ?? []).map(catalog=>{
      const key=renderer.format+':'+catalog.id
      if(!catalog.id || !catalog.version || !catalog.title || identities.has(key))throw Error('Invalid or duplicate UI catalog')
      identities.add(key)
      const document=memory.put({id:catalog.id,version:catalog.version,instructions:catalog.instructions,
        schema:catalog.schema,components:catalog.components})
      return {id:catalog.id,version:catalog.version,title:catalog.title,content:reference(document)}
    })}))
  const root=memory.put({description:'Installed UI formats and catalogs. One catalog content read supplies its grammar and component schemas. Reading never installs components or grants actions.',formats})
  // Snapshot all documentation, so later host mutations cannot change a bound
  // Tool description or the bytes returned by load.
  const content=new Content(id=>memory.get(id),root)
  if(address(content.get(root))!==root)throw Error('Invalid UI catalog content')
  return content
}
