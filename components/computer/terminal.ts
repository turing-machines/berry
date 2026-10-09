import {readFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {Site} from '../../server/site.ts'
import type {ProcessHandle} from '../../machine/computer.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {terminalControl} from '../../adapters/terminal/control.ts'

export async function terminalView(process: ProcessHandle, clock: Clock) {
  const control = terminalControl(process, clock)
  const library = dirname(fileURLToPath(import.meta.resolve('@xterm/xterm')))
  const site = new Site({index: '/index.html', files: [
    {path: '/index.html', mimeType: 'text/html', bytes: await readFile(new URL('./terminal.html', import.meta.url))},
    {path: '/xterm.js', mimeType: 'application/javascript', bytes: await readFile(join(library, 'xterm.js'))},
    {path: '/xterm.css', mimeType: 'text/css', bytes: await readFile(join(library, '../css/xterm.css'))},
  ], call: async () => {throw new Error('A terminal view exposes no machine invocations')},
    inspect: () => {throw new Error('Use the terminal resource')},
    resource: control,
  })
  try {return {url: await site.listen(), close: async () => {await control.close(); await site.close()}}}
  catch (error) {await control.close(); await site.close(); throw error}
}
