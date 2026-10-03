import {readFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {Site} from '../server/site.ts'
import type {ProcessHandle} from '../adapters/computer/process.ts'
import {isObject} from '../utils/object.ts'

// A scoped view of an already owned terminal. Human input and recorded Tool
// input reach the same handle; this view owns neither launch nor lifetime.
export async function terminalView(process: ProcessHandle) {
  const library = dirname(fileURLToPath(import.meta.resolve('@xterm/xterm')))
  const site = new Site({index: '/index.html', files: [
    {path: '/index.html', mimeType: 'text/html', bytes: await readFile(new URL('./terminal.html', import.meta.url))},
    {path: '/xterm.js', mimeType: 'application/javascript', bytes: await readFile(join(library, 'xterm.js'))},
    {path: '/xterm.css', mimeType: 'text/css', bytes: await readFile(join(library, '../css/xterm.css'))},
  ], call: async () => {throw new Error('A terminal view exposes no machine invocations')},
    inspect: () => {throw new Error('Use the terminal resource')},
    resource: {read: async () => ({...await process.read()}), send: async input => {
      if (!isObject(input)) throw new Error('Expected terminal input or dimensions')
      if (Object.keys(input).length === 1 && typeof input.chars === 'string') {
        await process.write(input.chars, false, AbortSignal.timeout(5000))
      } else if (Object.keys(input).length === 2 && typeof input.cols === 'number' && typeof input.rows === 'number' && process.resize) {
        await process.resize(input.cols, input.rows)
      } else throw new Error('Expected exactly chars, or cols and rows')
      return {accepted: true}
    }},
  })
  try {return {url: await site.listen(), close: () => site.close()}}
  catch (error) {await site.close(); throw error}
}
