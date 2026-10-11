import {mkdir,writeFile,readFile,readdir,unlink} from 'node:fs/promises'
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'
import {describeCatalog} from './catalog.mjs'

import {readdirSync} from 'node:fs'
import {cachedBuild, fingerprint, sourceOnly, buildEnvironment} from '../../scripts/build-cache.ts'
import {guardWorkload} from '../../scripts/workload.ts'

await guardWorkload()
const root = fileURLToPath(new URL('../../', import.meta.url))
const workingDirectory = fileURLToPath(new URL('./', import.meta.url))
// A clean checkout has no generated public directory yet. All invocations,
// including direct ones, enter the same guarded, content-verified build.
await mkdir(new URL('../app/public/', import.meta.url), {recursive: true})
await cachedBuild({name: 'ui', root,
  inputs: () => fingerprint(root, ['clients/ui-kit', 'clients/app', 'clients/shared',
    'clients/ui-kit/node_modules/.package-lock.json', 'clients/app/node_modules/.package-lock.json'],
    path => !path.endsWith('/node_modules/.package-lock.json') && sourceOnly(path)) + buildEnvironment(),
  outputs: () => ['adapters/json-render/dist/catalog.json', 'adapters/json-render/dist/client.js', 'adapters/json-render/dist/style.css',
    'adapters/json-render/dist/stream.js', 'adapters/json-render/dist/stream.d.ts', 'adapters/json-render/dist/licenses.txt',
    'clients/app/src/generated/diagram-runtime.ts', 'clients/app/src/generated/diagram-assets.ts',
    ...readdirSync(new URL('../app/public/', import.meta.url)).filter(name => /^diagram-runtime-[a-f0-9]{64}\.js$/.test(name)).map(name => 'clients/app/public/' + name)],
  async build() {
    const destination=new URL('../../adapters/json-render/dist/',import.meta.url)
    await mkdir(destination,{recursive:true})
    await build({absWorkingDir:workingDirectory,entryPoints:[fileURLToPath(new URL('stream.mjs',import.meta.url))],outfile:fileURLToPath(new URL('stream.js',destination)),bundle:true,minify:true,format:'esm',platform:'neutral',target:'es2022'})
    await writeFile(new URL('stream.d.ts',destination),'export function parseSpecStreamLine(line:string): {op:string;path:string;from?:string;value?:unknown} | null\nexport function applySpecStreamPatch(target:Record<string,unknown>,patch:unknown):Record<string,unknown>\n')
    const result=await build({absWorkingDir:workingDirectory,entryPoints:[fileURLToPath(new URL('client.jsx',import.meta.url))],bundle:true,write:false,minify:true,format:'iife',platform:'browser',target:'es2022',jsx:'automatic',
      alias:{'react-native':fileURLToPath(new URL('../app/node_modules/react-native-web/dist/index.js',import.meta.url)),
        react:fileURLToPath(new URL('node_modules/react',import.meta.url)),'react-dom':fileURLToPath(new URL('node_modules/react-dom',import.meta.url))},
      define:{'process.env.NODE_ENV':'"production"'},legalComments:'eof',metafile:true})
    await writeFile(new URL('client.js',destination),result.outputFiles[0].contents)
    const css=spawnSync(process.execPath,['node_modules/@tailwindcss/cli/dist/index.mjs','-i','style.css','-o',fileURLToPath(new URL('style.css',destination)),'--minify'],{cwd:new URL('.',import.meta.url),stdio:'inherit',timeout:60000})
    if(css.status!==0)throw Error('UI catalog CSS build failed')
    const descriptor=describeCatalog()
    const hash=createHash('sha256').update(JSON.stringify(descriptor)).update(result.outputFiles[0].contents).update(await readFile(new URL('style.css',destination))).update(await readFile(new URL('stream.js',destination))).digest('hex')
    await writeFile(new URL('catalog.json',destination),JSON.stringify({...descriptor,version:hash}))
    const packages=new Map(Object.keys(result.metafile.inputs).flatMap(path=>{
      const match=path.match(/^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\//)
      return match?[[match[2],new URL(match[1]+'/',import.meta.url)]]:[]
    }))
    const notices=[]
    for(const [name,directory] of [...packages].sort(([a],[b])=>a.localeCompare(b))){
      for(const file of (await readdir(directory)).filter(file=>/^(licen[sc]e|notice|copyright)(\.|$)/i.test(file)).sort()){
        notices.push(name+' — '+file+'\n'+await readFile(new URL(file,directory),'utf8'))
      }
    }
    await writeFile(new URL('licenses.txt',destination),notices.join('\n\n'))
    console.log(`Built ${Object.keys(descriptor.components).length} installed shadcn components (${hash.slice(0,12)})`)

    // Mermaid is a passive client renderer, bundled offline for web and WebView.
    // Its bytes do not participate in the executable JSON UI catalog identity.
    const diagram = await build({absWorkingDir:workingDirectory,entryPoints:[fileURLToPath(new URL('diagram.mjs',import.meta.url))],bundle:true,write:false,minify:true,format:'iife',platform:'browser',target:'es2022',legalComments:'inline'})
    const generated = new URL('../app/src/generated/', import.meta.url)
    await mkdir(generated, {recursive:true})
    await writeFile(new URL('diagram-runtime.ts',generated),`// Generated by clients/ui-kit/build.mjs.\nexport default ${JSON.stringify(diagram.outputFiles[0].text)}\n`)
    const publicAssets = new URL('../app/public/', import.meta.url)
    await mkdir(publicAssets, {recursive:true})
    const diagramFile = `diagram-runtime-${createHash('sha256').update(diagram.outputFiles[0].contents).digest('hex')}.js`
    for (const name of await readdir(publicAssets)) if (/^diagram-runtime-[a-f0-9]{64}\.js$/.test(name) && name !== diagramFile) await unlink(new URL(name, publicAssets))
    await writeFile(new URL(diagramFile, publicAssets), diagram.outputFiles[0].contents)
    await writeFile(new URL('diagram-assets.ts',generated),`// Generated by clients/ui-kit/build.mjs.\nexport const diagramScript = ${JSON.stringify('/' + diagramFile)}\n`)
  }})
