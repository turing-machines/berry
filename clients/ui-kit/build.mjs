import {mkdir,writeFile,readFile,readdir} from 'node:fs/promises'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {build} from 'esbuild'
import {describeCatalog} from './catalog.mjs'

const destination=new URL('../../adapters/json-render/dist/',import.meta.url)
await mkdir(destination,{recursive:true})
await build({entryPoints:[new URL('stream.mjs',import.meta.url).pathname],outfile:new URL('stream.js',destination).pathname,bundle:true,minify:true,format:'esm',platform:'neutral',target:'es2022'})
await writeFile(new URL('stream.d.ts',destination),'export function parseSpecStreamLine(line:string): {op:string;path:string;from?:string;value?:unknown} | null\nexport function applySpecStreamPatch(target:Record<string,unknown>,patch:unknown):Record<string,unknown>\n')
const result=await build({entryPoints:[new URL('client.jsx',import.meta.url).pathname],bundle:true,write:false,minify:true,format:'iife',platform:'browser',target:'es2022',define:{'process.env.NODE_ENV':'"production"'},legalComments:'eof',metafile:true})
await writeFile(new URL('client.js',destination),result.outputFiles[0].contents)
const css=spawnSync(process.execPath,['node_modules/@tailwindcss/cli/dist/index.mjs','-i','style.css','-o',new URL('style.css',destination).pathname,'--minify'],{cwd:new URL('.',import.meta.url),stdio:'inherit',timeout:60000})
if(css.status!==0)throw Error('UI catalog CSS build failed')
const descriptor=describeCatalog()
const hash=createHash('sha256').update(JSON.stringify(descriptor)).update(result.outputFiles[0].contents).update(await readFile(new URL('style.css',destination))).update(await readFile(new URL('stream.js',destination))).digest('hex')
await writeFile(new URL('catalog.json',destination),JSON.stringify({...descriptor,version:hash}))
const packages=new Set(Object.keys(result.metafile.inputs).map(path=>path.match(/node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1]).filter(Boolean))
const notices=[]
for(const name of [...packages].sort()){
  const directory=new URL('node_modules/'+name+'/',import.meta.url)
  for(const file of (await readdir(directory)).filter(file=>/^(licen[sc]e|notice|copyright)(\.|$)/i.test(file)).sort()){
    notices.push(name+' — '+file+'\n'+await readFile(new URL(file,directory),'utf8'))
  }
}
await writeFile(new URL('licenses.txt',destination),notices.join('\n\n'))
console.log(`Built ${Object.keys(descriptor.components).length} installed shadcn components (${hash.slice(0,12)})`)
