import {readFileSync} from 'node:fs'
const {dependencies} = JSON.parse(readFileSync(process.argv[2], 'utf8'))
const preload = new URL('./dependencies.mjs?dependencies=' + encodeURIComponent(dependencies), import.meta.url).href
process.execArgv.push('--import', preload)
await import(preload)
await import('./bridge.ts')
