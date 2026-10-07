import {readFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {randomUUID} from 'node:crypto'
import {Site} from '../../server/site.ts'
import type {ProcessHandle} from '../../machine/computer.ts'
import type {Clock} from '../../machine/control/clock.ts'
import {isObject} from '../../utils/object.ts'

// This view owns one expiring human input/geometry lease over an existing PTY.
// Observers need no lease. Ordinary admitted Tool input remains independent;
// releasing or losing a view never stops or reconstructs the process.
export async function terminalView(process: ProcessHandle, clock: Clock) {
  let control: {client: string; token: string; until: number; sequence: number} | undefined
  let closed = false, pending = 0, tail: Promise<void> = Promise.resolve()
  const current = () => control && control.until > clock.now() ? control : undefined
  const lease = (token: unknown) => {
    const held = current()
    if (closed || !held || token !== held.token) throw new Error('Terminal control expired or belongs to another view. No input was sent.')
    return held
  }
  const library = dirname(fileURLToPath(import.meta.resolve('@xterm/xterm')))
  const site = new Site({index: '/index.html', files: [
    {path: '/index.html', mimeType: 'text/html', bytes: await readFile(new URL('./terminal.html', import.meta.url))},
    {path: '/xterm.js', mimeType: 'application/javascript', bytes: await readFile(join(library, 'xterm.js'))},
    {path: '/xterm.css', mimeType: 'text/css', bytes: await readFile(join(library, '../css/xterm.css'))},
  ], call: async () => {throw new Error('A terminal view exposes no machine invocations')},
    inspect: () => {throw new Error('Use the terminal resource')},
    resource: {read: async () => ({...await process.read(), presentation: 'terminal/1', control: {held: !!current(), pending}}), send: async input => {
      if (!isObject(input)) throw new Error('Expected terminal input or dimensions')
      if (closed || process.finished) throw new Error('Terminal input is unavailable')
      const {operation} = input
      if (operation === 'claim' && Object.keys(input).length === 2 && typeof input.client === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(input.client)) {
        const held = current()
        if (held && held.client !== input.client || !held && pending) throw new Error('Another view still controls this terminal. Observe it or wait for control to be released.')
        control = held ?? {client: input.client, token: randomUUID(), until: clock.now() + 10000, sequence: 0}
        return {token: control.token, until: control.until, sequence: control.sequence}
      }
      const held = lease(input.token)
      if (operation === 'renew' && Object.keys(input).length === 2) {
        held.until = clock.now() + 10000
        return {until: held.until}
      }
      if (operation === 'release' && Object.keys(input).length === 2) {control = undefined; return {released: true}}
      const write = operation === 'write' && Object.keys(input).length === 4 && typeof input.chars === 'string'
        && input.chars.length > 0 && input.chars.length <= 16384
      const resize = operation === 'resize' && Object.keys(input).length === 5 && Number.isInteger(input.cols) && Number.isInteger(input.rows)
        && Number(input.cols) >= 20 && Number(input.cols) <= 240 && Number(input.rows) >= 5 && Number(input.rows) <= 80 && process.resize
      if (!write && !resize || !Number.isSafeInteger(input.sequence) || Number(input.sequence) <= held.sequence || pending >= 32)
        throw new Error('Terminal command is invalid, already attempted or exceeds capacity. Inspect the screen; no input was replayed.')
      // Consume before dispatch. A lost receipt cannot cause the same command
      // to be typed twice, and a revoked queued command cannot reach the PTY.
      held.sequence = Number(input.sequence)
      pending++
      const command = tail.catch(() => {}).then(async () => {
        lease(input.token)
        if (write) await process.write(input.chars as string, false, AbortSignal.timeout(5000))
        else await process.resize!(Number(input.cols), Number(input.rows))
      }).catch(error => {if (control === held) control = undefined; throw error}).finally(() => {pending--})
      tail = command
      await command
      return {accepted: true, sequence: input.sequence!}
    }},
  })
  try {return {url: await site.listen(), close: async () => {closed = true; control = undefined; await tail.catch(() => {}); await site.close()}}}
  catch (error) {await site.close(); throw error}
}
