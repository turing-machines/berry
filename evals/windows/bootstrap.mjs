import {readFileSync} from 'node:fs'
import {setEnvironmentData} from 'node:worker_threads'
const {dependencies} = JSON.parse(readFileSync(process.argv[2], 'utf8'))
setEnvironmentData('berry.evaluation.dependencies', {dependencies})
const preload = new URL('./dependencies.mjs', import.meta.url).href
process.execArgv.push('--import', preload)
await import(preload)
await import('./bridge.ts')
