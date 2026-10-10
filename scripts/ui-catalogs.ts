import {cpSync,existsSync,mkdirSync,readdirSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {createCatalog,readCatalogArtifacts} from '../adapters/json-render/catalog.ts'

const directory=(path:string)=>pathToFileURL(path+'/')
function catalogPaths(source:string) {
  const captured=join(source,'captured')
  return [source,...(existsSync(captured)?readdirSync(captured,{withFileTypes:true}).map(entry=>{
    if(!entry.isDirectory() || !/^[a-f0-9]{64}$/.test(entry.name))throw Error('Invalid captured UI catalog directory')
    return join(captured,entry.name)
  }):[])]
}

// Carry immutable renderer resources from an explicitly supplied distribution.
// No host code, machine state or current-name selection is imported.
export function retainUICatalogs(source:string,destination:string) {
  source=resolve(source);destination=resolve(destination)
  if(source===destination)throw Error('UI catalog source and destination must differ')
  const selected=createCatalog(readCatalogArtifacts(directory(destination)))
  const paths=catalogPaths(source)
  const retained:string[]=[]
  for(const path of paths){
    const artifacts=readCatalogArtifacts(directory(path)),catalog=createCatalog(artifacts)
    if(catalog.descriptor.version===selected.descriptor.version)continue
    const target=join(destination,'captured',catalog.descriptor.version)
    if(existsSync(target)){
      const existing=createCatalog(readCatalogArtifacts(directory(target)))
      if(existing.descriptor.version!==catalog.descriptor.version)throw Error('Captured UI catalog has changed')
    }else{
      mkdirSync(target,{recursive:true})
      for(const name of ['catalog.json','client.js','style.css','stream.js','licenses.txt'])if(existsSync(join(path,name)))cpSync(join(path,name),join(target,name))
      if(createCatalog(readCatalogArtifacts(directory(target))).descriptor.version!==catalog.descriptor.version)throw Error('UI catalog copy changed')
    }
    retained.push(catalog.descriptor.version)
  }
  return retained
}
// A prebuilt candidate is immutable. Refuse a lossy delivery instead of
// patching an artifact after qualification or guessing which old UI is unused.
export function verifyUICatalogs(source:string,destination:string) {
  const current=new Set(catalogPaths(destination).map(path=>createCatalog(readCatalogArtifacts(directory(path))).descriptor.version))
  for(const path of catalogPaths(source)){
    const original=createCatalog(readCatalogArtifacts(directory(path)))
    if(!current.has(original.descriptor.version))throw Error('Desktop candidate omits an installed UI catalog: '+original.descriptor.version)
  }
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const [source,destination,...extra]=process.argv.slice(2)
  if(!source || !destination || extra.length)throw Error('Usage: node scripts/ui-catalogs.ts <verified-old-dist> <candidate-dist>')
  console.log(JSON.stringify({retained:retainUICatalogs(source,destination)}))
}
