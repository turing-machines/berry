import {valuePageBytes, type Value} from '../../runtime/memory/value.ts'
import {randomUUID} from 'node:crypto'
import type {ProcessHandle} from '../process/contract.ts'
import type {Clock} from '../../runtime/time/clock.ts'
import {hasKeys, isObject} from '../../utils/object.ts'
import {Refusal} from '../refusal.ts'
import {hasApplicationCursorKeys, translateTerminalKey} from './keys.ts'
import {terminalSize} from './size.ts'

// Once the terminal accepted any bytes, callers must inspect its screen before retrying.
export class TerminalInputUncertain extends Error {}

// Keys an agent presses by name, as Playwright names them for a page, and
// what a terminal receives for each: an agent writes no escapes. Incident
// 2026-10-18: told to end a command with \r, models typed a backslash and an
// r, then other escapes as text, and no command ever ran.
const sequences: Readonly<Record<string, string>> = {
  Enter: '\r', Tab: '\t', Escape: '\x1b', Backspace: '\x7f', Delete: '\x1b[3~', Space: ' ',
  ArrowUp: '\x1b[A', ArrowDown: '\x1b[B', ArrowRight: '\x1b[C', ArrowLeft: '\x1b[D',
  Home: '\x1b[H', End: '\x1b[F', PageUp: '\x1b[5~', PageDown: '\x1b[6~',
  F1: '\x1bOP', F2: '\x1bOQ', F3: '\x1bOR', F4: '\x1bOS',
  F5: '\x1b[15~', F6: '\x1b[17~', F7: '\x1b[18~', F8: '\x1b[19~',
  F9: '\x1b[20~', F10: '\x1b[21~', F11: '\x1b[23~', F12: '\x1b[24~',
  ...Object.fromEntries([...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].map(letter => ['Control+' + letter, String.fromCharCode(letter.charCodeAt(0) - 64)])),
}
export const terminalKeys = Object.keys(sequences)

// This view owns one expiring human input/geometry lease over an existing PTY,
// claimed by the person's typing in it. Observers need no lease. An agent types
// without one, but never while a person holds it: their typing took the
// terminal over, and it is theirs until they stop. Releasing or losing a view never stops or
// reconstructs the process. The last input names who sent it and when, so a
// client can follow an agent typing and an agent can tell the person typed.
export function terminalControl(process: ProcessHandle, clock: Clock) {
  let control: {client: string; token: string; until: number; sequence: number} | undefined
  let closed = false, pending = 0, tail: Promise<void> = Promise.resolve()
  let typed: {by: 'agent' | 'person'; at: number} | undefined
  const sendText = async (chars: string, by: 'agent' | 'person', signal: AbortSignal) => {
    await process.write(chars, false, signal)
    typed = {by, at: clock.now()}
  }
  const current = () => control && control.until > clock.now() ? control : undefined
  const lease = (token: unknown) => {
    const held = current()
    if (closed || !held || token !== held.token) throw new Error('Terminal control expired or belongs to another view. No input was sent.')
    return held
  }
  const shown = (observation: Awaited<ReturnType<ProcessHandle['read']>>) =>
    ({...observation, presentation: 'terminal/1', control: {held: !!current(), pending}, ...(typed ? {input: typed} : {})})
  return {read: async () => shown(await process.read()),
    // A view's next screen as soon as it changes; a quiet second answers too,
    // so who holds the terminal shows without new output.
    observe: async (after: number, signal: AbortSignal) => shown(await process.observe(after, 1000, signal)),
    send: async (input: unknown) => {
      if (!isObject(input)) throw new Error('Expected terminal input or dimensions')
      const {operation} = input
      if (operation === 'release' && Object.keys(input).length === 2) {
        if (!closed && current()?.token === input.token) control = undefined
        return {released: true}
      }
      if (closed || process.finished) throw new Error('Terminal input is unavailable')
      if (operation === 'claim' && Object.keys(input).length === 2 && typeof input.client === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(input.client)) {
        const held = current()
        if (held && held.client !== input.client || !held && pending) throw new Error('Another view still controls this terminal. Observe it or wait for control to be released.')
        control = held ?? {client: input.client, token: randomUUID(), until: clock.now() + 10000, sequence: 0}
        return {token: control.token, until: control.until, sequence: control.sequence}
      }
      // Viewport geometry belongs to the displaying pane even when typing focus
      // is elsewhere (e.g. an unfocused companion pane watching an agent type).
      if (operation === 'resize' && Object.keys(input).length === 3 && typeof input.cols === 'number' && typeof input.rows === 'number' && process.resize) {
        if (current()) throw new Error('Another view holds terminal control; resize ignored.')
        const fitted = terminalSize(input.cols, input.rows)
        pending++
        const command = tail.catch(() => {}).then(async () => {
          if (!closed && !process.finished && !current()) await process.resize!(fitted.cols, fitted.rows)
        }).finally(() => {pending--})
        tail = command
        await command
        return {accepted: true, cols: fitted.cols, rows: fitted.rows}
      }
      const held = lease(input.token)
      if (operation === 'renew' && Object.keys(input).length === 2) {
        held.until = clock.now() + 10000
        return {until: held.until}
      }
      const write = operation === 'write' && Object.keys(input).length === 4 && typeof input.chars === 'string'
        && input.chars.length > 0 && input.chars.length <= 16384
      const resize = operation === 'resize' && Object.keys(input).length === 5 && typeof input.cols === 'number' && typeof input.rows === 'number'
        && process.resize && terminalSize(input.cols, input.rows)
      if (!write && !resize || !Number.isSafeInteger(input.sequence) || Number(input.sequence) <= held.sequence || pending >= 32)
        throw new Error('Terminal command is invalid, already attempted or exceeds capacity. Inspect the screen; no input was replayed.')
      // Consume before dispatch. A lost receipt cannot cause the same command
      // to be typed twice, and a revoked queued command cannot reach the PTY.
      held.sequence = Number(input.sequence)
      pending++
      const command = tail.catch(() => {}).then(async () => {
        lease(input.token)
        if (write) await sendText(input.chars as string, 'person', AbortSignal.timeout(5000))
        else if (resize) await process.resize!(resize.cols, resize.rows)
      }).catch(error => {if (control === held) control = undefined; throw error}).finally(() => {pending--})
      tail = command
      await command
      return {accepted: true, sequence: Number(input.sequence)}
    },
    input: () => typed,
    // Whether a person's typing holds the terminal now.
    held: () => !!current(),
    // Keys an agent types, after any queued input, once the terminal has been
    // quiet for 300 ms or after 3 s while its output keeps coming.
    type: async (input: Value, signal: AbortSignal) => {
      if (!isObject(input) || !hasKeys(input, [], ['chars', 'keys'])
        || input.chars !== undefined && typeof input.chars !== 'string'
        || input.keys !== undefined && (!Array.isArray(input.keys) || !input.keys.every(key => typeof key === 'string')))
        throw new Refusal('Terminal input requires text and named keys')
      const chars = (input.chars as string | undefined) ?? '', keys = (input.keys as string[] | undefined) ?? []
      const refuse = () => {
        if (closed || process.finished) throw new Refusal('This terminal has ended; nothing was typed.')
        if (current()) throw new Refusal('The person is typing in this terminal. Nothing was typed. Wait until they stop, then read the screen again before typing.')
      }
      refuse()
      if (!chars && !keys.length) throw new Refusal('Provide non-empty chars and/or keys (e.g. {chars: "ls", keys: ["Enter"]}).')
      if (Buffer.byteLength(chars) > valuePageBytes || keys.length > 32)
        throw new Refusal(`Type up to ${valuePageBytes} UTF-8 bytes and press up to 32 keys. Nothing was typed.`)
      const unknown = keys.find(key => !Object.hasOwn(sequences, key))
      if (unknown !== undefined) throw new Refusal(`Unknown key ${JSON.stringify(unknown)}; press one of ${terminalKeys.join(', ')}.`)
      // Text that ends in a key written out, as \r or <Enter>, is a key meant
      // to be pressed: typed as text it runs nothing and leaves junk on the line.
      if (!keys.length && /(\\r|\\n|<enter>|\{enter\}|\^m)$/i.test(chars))
        throw new Refusal('Nothing was typed: the text ends in a key written out as text. Type the text as it is and press the key with keys, such as keys ["Enter"].')
      // A line break in the text is pressed as Enter, as a terminal does with pasted text.
      const text = chars.replace(/\r?\n/g, '\r')
      let cursor = process.cursor, sent = false
      pending++
      const command = tail.catch(() => {}).then(async () => {
        refuse()
        const appCursor = keys.length ? hasApplicationCursorKeys((await process.read()).screen?.ansi) : false
        const pressed = keys.map(key => translateTerminalKey(sequences[key]!, appCursor)).join('')
        cursor = process.cursor
        // Keys go after the text has reached the program, as a person presses
        // Enter after typing: a program reading input in bursts, as an
        // interactive agent's prompt does, takes text and Enter together as a
        // paste. The text is answered first, or 150 ms pass.
        if (text) {
          await sendText(text, 'agent', signal)
          sent = true
          if (pressed) await process.observe(cursor, 150, signal)
        }
        if (pressed) {
          if (closed || process.finished) throw new Error('Terminal input is unavailable; remaining keys were not sent')
          await sendText(pressed, 'agent', signal)
          sent = true
        }
      }).finally(() => {pending--})
      tail = command
      try {
        await command
        for (const deadline = clock.now() + 3000; clock.now() < deadline;) {
          const page = await process.observe(cursor, 300, signal)
          if (page.cursor === cursor || page.state === 'exited') break
          cursor = page.cursor
        }
      } catch (cause) {
        if (!sent) throw cause
        throw new TerminalInputUncertain('Terminal input was sent, but completion could not be confirmed. Read the screen before continuing; do not repeat the input.', {cause})
      }
    },
    close: async () => {closed = true; control = undefined; await tail.catch(() => {})}}
}

