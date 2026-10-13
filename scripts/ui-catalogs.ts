import {cpSync,existsSync,mkdirSync} from 'node:fs'
import {resolve,join} from 'node:path'
import {pathToFileURL,fileURLToPath} from 'node:url'
type CatalogReader = typeof import('../adapters/json-render/catalog.ts')
const implementation = new URL('../adapters/json-render/catalog.ts', import.meta.url).href

const directory=(path:string)=>pathToFileURL(path+'/')
function catalogs(source:string, {createCatalog,readCatalogArtifacts,readCapturedCatalogs}: CatalogReader) {
  return [{path:source,catalog:createCatalog(readCatalogArtifacts(directory(source)))},
    ...readCapturedCatalogs(directory(join(source,'captured'))).map(catalog=>({path:join(source,'captured',catalog.descriptor.version),catalog}))]
}

// Carry immutable renderer resources from an explicitly supplied distribution.
// No host code, machine state or current-name selection is imported.
export async function retainUICatalogs(source:string,destination:string) {
  const reader: CatalogReader = await import(implementation)
  const {createCatalog,readCatalogArtifacts} = reader
  source=resolve(source);destination=resolve(destination)
  if(source===destination)throw Error('UI catalog source and destination must differ')
  const selected=createCatalog(readCatalogArtifacts(directory(destination)))
  const snapshots=catalogs(source,reader)
  const retained:string[]=[]
  for(const {path,catalog} of snapshots){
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
export async function verifyUICatalogs(source:string,destination:string, readerURL=implementation) {
  const reader: CatalogReader = await import(readerURL)
  const current=new Set(catalogs(destination,reader).map(({catalog})=>catalog.descriptor.version))
  for(const {catalog:original} of catalogs(source,reader)){
    if(!current.has(original.descriptor.version))throw Error('Desktop candidate omits an installed UI catalog: '+original.descriptor.version)
  }
}
if(process.argv[1]===fileURLToPath(import.meta.url)){
  const [source,destination,...extra]=process.argv.slice(2)
  if(!source || !destination || extra.length)throw Error('Usage: node scripts/ui-catalogs.ts <verified-old-dist> <candidate-dist>')
  console.log(JSON.stringify({retained:await retainUICatalogs(source,destination)}))
}
