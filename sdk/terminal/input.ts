import {sanitizeLine, sanitizeMultiline} from './text.ts'

const pasteEnd = '\x1b[201~'

// Alt+<key> chords across ESC+char, CSI-u (including base layout key) and modifyOtherKeys.
const altKeys: Readonly<Record<string, TerminalKey>> = {
  '1': 'alt+1', '2': 'alt+2',
  p: 'alt+p', P: 'alt+p',
  q: 'alt+q', Q: 'alt+q',
  s: 'alt+s', S: 'alt+s',
  t: 'alt+t', T: 'alt+t',
  u: 'alt+u', U: 'alt+u',
  w: 'alt+w', W: 'alt+w',
  z: 'alt+z', Z: 'alt+z',
}

function decodeAltKey(seq: string): TerminalKey | undefined {
  if (seq.length === 2 && seq[0] === '\x1b') return altKeys[seq[1]!]
  const csiu = /^\x1b\[(\d+)(?::\d*)?(?::(\d+))?;(?:3|4)(?::\d+)?u$/.exec(seq)
  if (csiu) {
    const code = Number(csiu[2] ?? csiu[1])
    if (Number.isSafeInteger(code) && code >= 0 && code <= 0x10ffff) return altKeys[String.fromCodePoint(code)]
    return undefined
  }
  const mod = /^\x1b\[27;(?:3|4);(\d+)~$/.exec(seq)
  if (!mod) return undefined
  const code = Number(mod[1])
  if (!Number.isSafeInteger(code) || code < 0 || code > 0x10ffff) return undefined
  return altKeys[String.fromCodePoint(code)]
}

export type TerminalKey =
  | 'escape' | 'enter' | 'newline' | 'tab' | 'shift+tab' | 'backspace' | 'insert' | 'delete'
  | 'ctrl+f1' | 'ctrl+f2' | 'f2' | 'f3' | 'f4' | 'f5' | 'f6' | 'f7' | 'f8'
  | 'up' | 'down' | 'left' | 'right' | 'home' | 'end'
  | 'alt+1' | 'alt+2' | 'alt+p' | 'alt+q' | 'alt+s' | 'alt+t' | 'alt+u' | 'alt+w' | 'alt+z' | 'alt+left' | 'alt+right' | 'ctrl+]'
  | 'ctrl+home' | 'ctrl+end' | 'pageup' | 'pagedown' | 'shift+pageup' | 'shift+pagedown' | 'scroll+up' | 'scroll+down'
  | 'ctrl+a' | 'ctrl+c' | 'ctrl+d' | 'ctrl+e' | 'ctrl+g' | 'ctrl+k' | 'ctrl+l' | 'ctrl+o' | 'ctrl+p' | 'ctrl+q' | 'ctrl+r' | 'ctrl+s' | 'ctrl+u' | 'ctrl+w'

export type TerminalMouseAction = 'wheel-up' | 'wheel-down' | 'down' | 'drag' | 'up'

// Both wheel notches and touchpad gestures arrive as terminal mouse reports.
export function wheelRows(action: TerminalMouseAction): number {
  if (action === 'wheel-up') return -3
  if (action === 'wheel-down') return 3
  return 0
}

export type TerminalInputEvent =
  | Readonly<{type: 'key'; key: TerminalKey}>
  | Readonly<{type: 'text'; text: string}>
  | Readonly<{type: 'mouse'; action: TerminalMouseAction; col: number; row: number}>
  | Readonly<{type: 'focus'; focused: boolean}>
  | Readonly<{type: 'sequence'}>
  | Readonly<{type: 'eof'}>

type MouseModes = {mode(number: number): boolean}

export function tracksMouse(display: MouseModes): boolean {
  return [9, 1000, 1002, 1003].some(mode => display.mode(mode))
}

export function encodeMouse(display: MouseModes, event: Extract<TerminalInputEvent, {type: 'mouse'}>, row = event.row): string {
  if (!tracksMouse(display)) return ''
  const button = event.action === 'wheel-up' ? 64 : event.action === 'wheel-down' ? 65 : event.action === 'drag' ? 32 : 0
  if (display.mode(1006)) return '\x1b[<' + button + ';' + event.col + ';' + row + (event.action === 'up' ? 'm' : 'M')
  return '\x1b[M' + String.fromCharCode(32 + (event.action === 'up' ? 3 : button), 32 + event.col, 32 + row)
}

export type TerminalReadable = Readonly<{
  isTTY?: boolean
  setRawMode?(mode: boolean): unknown
  setEncoding?(encoding: BufferEncoding): unknown
  on(event: 'data', listener: (chunk: string) => void): unknown
  off(event: 'data', listener: (chunk: string) => void): unknown
  once(event: 'end', listener: () => void): unknown
  off(event: 'end', listener: () => void): unknown
  resume?(): unknown
  pause?(): unknown
}>

// Raw TTY byte-stream decoder: codepoint-safe text, CSI/SS3 navigation, SGR and
// legacy X10 mouse, focus reports, and 25 ms bare-Escape disambiguation.
export class TerminalInput {
  readonly #stream: TerminalReadable
  readonly #emit: (event: TerminalInputEvent) => void
  #sequence = ''
  readonly #onData = (chunk: string) => {this.#feed(chunk)}
  readonly #onEnd = () => {this.#emit({type: 'eof'})}
  #opened = false
  #escape = ''
  #paste: string | undefined
  #escTimer: ReturnType<typeof setTimeout> | null = null

  constructor(emit: (event: TerminalInputEvent, sequence: string) => void, stream: TerminalReadable = process.stdin) {
    this.#emit = event => emit(event, this.#sequence)
    this.#stream = stream
  }

  open(): void {
    if (this.#opened) return
    this.#opened = true
    if (this.#stream.isTTY) this.#stream.setRawMode?.(true)
    this.#stream.setEncoding?.('utf8')
    this.#stream.on('data', this.#onData)
    this.#stream.once('end', this.#onEnd)
    this.#stream.resume?.()
  }

  close(): void {
    if (!this.#opened) return
    this.#opened = false
    this.#paste = undefined
    this.#escape = ''
    if (this.#escTimer) {clearTimeout(this.#escTimer); this.#escTimer = null}
    this.#stream.off('data', this.#onData)
    this.#stream.off('end', this.#onEnd)
    this.#stream.pause?.()
    if (this.#stream.isTTY) this.#stream.setRawMode?.(false)
  }

  feed(chunk: string): void {
    this.#feed(chunk)
  }

  #emitMouse(btn: number, col: number, row: number, press: boolean): void {
    if ((btn & 0xc3) === 64) {this.#emit({type: 'mouse', action: 'wheel-up', col, row}); return}
    if ((btn & 0xc3) === 65) {this.#emit({type: 'mouse', action: 'wheel-down', col, row}); return}
    if ((btn & 32) !== 0) {this.#emit({type: 'mouse', action: 'drag', col, row}); return}
    if (press && (btn & 0x03) === 0) {this.#emit({type: 'mouse', action: 'down', col, row}); return}
    if (!press) this.#emit({type: 'mouse', action: 'up', col, row})
  }

  #decodeEscape(seq: string): void {
    const alt = decodeAltKey(seq)
    if (alt) {this.#emit({type: 'key', key: alt}); return}
    if (seq === '\x1b[1;3D') {this.#emit({type: 'key', key: 'alt+left'}); return}
    if (seq === '\x1b[1;3C') {this.#emit({type: 'key', key: 'alt+right'}); return}
    if (seq === '\x1b[Z') {this.#emit({type: 'key', key: 'shift+tab'}); return}
    if (seq === '\x1b[200~') {this.#paste = ''; return}
    if (seq === '\x1b[I') {this.#emit({type: 'focus', focused: true}); return}
    if (seq === '\x1b[O') {this.#emit({type: 'focus', focused: false}); return}
    if (seq === '\x1b\r' || seq === '\x1b[13;2u' || seq === '\x1b[27;2;13~') {this.#emit({type: 'key', key: 'newline'}); return}
    if (/^\x1b\[<[0-9;]+[Mm]$/.test(seq)) {
      const [btn, col, row] = seq.slice(3, -1).split(';').map(Number)
      if (btn !== undefined && col !== undefined && row !== undefined) this.#emitMouse(btn, col, row, seq.endsWith('M'))
      return
    }
    if (seq === '\x1b[5~') {this.#emit({type: 'key', key: 'pageup'}); return}
    if (seq === '\x1b[6~') {this.#emit({type: 'key', key: 'pagedown'}); return}
    if (seq === '\x1b[5;2~') {this.#emit({type: 'key', key: 'shift+pageup'}); return}
    if (seq === '\x1b[6;2~') {this.#emit({type: 'key', key: 'shift+pagedown'}); return}
    if (seq === '\x1b[1;2A' || seq === '\x1b[1;5A') {this.#emit({type: 'key', key: 'scroll+up'}); return}
    if (seq === '\x1b[1;2B' || seq === '\x1b[1;5B') {this.#emit({type: 'key', key: 'scroll+down'}); return}
    if (seq === '\x1b[1;5H' || seq === '\x1b[7^') {this.#emit({type: 'key', key: 'ctrl+home'}); return}
    if (seq === '\x1b[1;5F' || seq === '\x1b[8^') {this.#emit({type: 'key', key: 'ctrl+end'}); return}
    if (seq === '\x1b[D' || seq === '\x1bOD') {this.#emit({type: 'key', key: 'left'}); return}
    if (seq === '\x1b[C' || seq === '\x1bOC') {this.#emit({type: 'key', key: 'right'}); return}
    if (seq === '\x1b[H' || seq === '\x1b[1~' || seq === '\x1bOH') {this.#emit({type: 'key', key: 'home'}); return}
    if (seq === '\x1b[F' || seq === '\x1b[4~' || seq === '\x1bOF') {this.#emit({type: 'key', key: 'end'}); return}
    if (seq === '\x1b[2~') {this.#emit({type: 'key', key: 'insert'}); return}
    if (seq === '\x1b[3~') {this.#emit({type: 'key', key: 'delete'}); return}
    if (seq === '\x1b[1;5P' || seq === '\x1b[11;5~' || seq === '\x1b[11^') {this.#emit({type: 'key', key: 'ctrl+f1'}); return}
    if (seq === '\x1b[1;5Q' || seq === '\x1b[12;5~' || seq === '\x1b[12^') {this.#emit({type: 'key', key: 'ctrl+f2'}); return}
    if (seq === '\x1b[111;5u' || seq === '\x1b[27;5;111~') {this.#emit({type: 'key', key: 'ctrl+o'}); return}
    if (seq === '\x1b[112;5u' || seq === '\x1b[27;5;112~') {this.#emit({type: 'key', key: 'ctrl+p'}); return}
    if (seq === '\x1bOQ' || seq === '\x1b[12~') {this.#emit({type: 'key', key: 'f2'}); return}
    if (seq === '\x1bOR' || seq === '\x1b[13~') {this.#emit({type: 'key', key: 'f3'}); return}
    if (seq === '\x1bOS' || seq === '\x1b[14~') {this.#emit({type: 'key', key: 'f4'}); return}
    if (seq === '\x1b[15~') {this.#emit({type: 'key', key: 'f5'}); return}
    if (seq === '\x1b[17~') {this.#emit({type: 'key', key: 'f6'}); return}
    if (seq === '\x1b[18~') {this.#emit({type: 'key', key: 'f7'}); return}
    if (seq === '\x1b[19~') {this.#emit({type: 'key', key: 'f8'}); return}
    if (seq === '\x1b[A' || seq === '\x1bOA') {this.#emit({type: 'key', key: 'up'}); return}
    if (seq === '\x1b[B' || seq === '\x1bOB') {this.#emit({type: 'key', key: 'down'}); return}
    this.#emit({type: 'sequence'})
  }

  #feed(chunk: string): void {
    if (this.#escTimer) {clearTimeout(this.#escTimer); this.#escTimer = null}
    let i = 0
    while (i < chunk.length) {
      // Pasted control bytes are text, including Enter. The closing marker can
      // span two reads, so search from its earliest possible starting point.
      if (this.#paste !== undefined) {
        const from = Math.max(0, this.#paste.length - pasteEnd.length + 1)
        this.#paste += chunk.slice(i)
        const end = this.#paste.indexOf(pasteEnd, from)
        if (end < 0) return
        this.#sequence = '\x1b[200~' + this.#paste.slice(0, end) + pasteEnd
        const text = sanitizeMultiline(this.#paste.slice(0, end))
        chunk = this.#paste.slice(end + pasteEnd.length)
        this.#paste = undefined
        if (text) this.#emit({type: 'text', text})
        i = 0
        continue
      }
      if (this.#escape) {
        if (this.#escape === '\x1b' && chunk[i] === '\x1b') {
          this.#sequence = '\x1b'
          this.#emit({type: 'key', key: 'escape'})
          i++
          continue
        }
        this.#escape += chunk[i++]!
        this.#sequence = this.#escape
        if (this.#escape === '\x1b\r') {this.#decodeEscape(this.#escape); this.#escape = ''; continue}
        if (this.#escape.startsWith('\x1b[M')) {
          if (Array.from(this.#escape).length === 6) {
            const code = this.#escape.charCodeAt(3) - 32
            const col = this.#escape.charCodeAt(4) - 32
            const row = this.#escape.charCodeAt(5) - 32
            this.#emitMouse(code, col, row, (code & 0x03) !== 3)
            this.#escape = ''
          }
          continue
        }
        if (this.#escape.length === 2 && this.#escape[1] !== '[' && this.#escape[1] !== 'O') {this.#decodeEscape(this.#escape); this.#escape = ''; continue}
        if (/^\x1b(?:\[[<0-9;?]*[A-Za-z~^]|O[A-Za-z])$/.test(this.#escape)) {
          this.#decodeEscape(this.#escape)
          this.#escape = ''
        } else if (this.#escape.length > 24) this.#escape = ''
        continue
      }
      const cp = chunk.codePointAt(i)!
      const ch = String.fromCodePoint(cp)
      this.#sequence = ch
      i += ch.length
      if (ch === '\x1b') {this.#escape = ch; continue}
      if (ch === '\x04') {this.#emit({type: 'key', key: 'ctrl+d'}); continue}
      if (ch === '\x1d') {this.#emit({type: 'key', key: 'ctrl+]'}); continue}
      if (ch === '\x03') {this.#emit({type: 'key', key: 'ctrl+c'}); continue}
      if (ch === '\x07') {this.#emit({type: 'key', key: 'ctrl+g'}); continue}
      if (ch === '\x13') {this.#emit({type: 'key', key: 'ctrl+s'}); continue}
      if (ch === '\x11') {this.#emit({type: 'key', key: 'ctrl+q'}); continue}
      if (ch === '\x12') {this.#emit({type: 'key', key: 'ctrl+r'}); continue}
      if (ch === '\x10') {this.#emit({type: 'key', key: 'ctrl+p'}); continue}
      if (ch === '\x0f') {this.#emit({type: 'key', key: 'ctrl+o'}); continue}
      if (ch === '\x01') {this.#emit({type: 'key', key: 'ctrl+a'}); continue}
      if (ch === '\x05') {this.#emit({type: 'key', key: 'ctrl+e'}); continue}
      if (ch === '\x15') {this.#emit({type: 'key', key: 'ctrl+u'}); continue}
      if (ch === '\x0b') {this.#emit({type: 'key', key: 'ctrl+k'}); continue}
      if (ch === '\x17') {this.#emit({type: 'key', key: 'ctrl+w'}); continue}
      if (ch === '\x0c') {this.#emit({type: 'key', key: 'ctrl+l'}); continue}
      if (ch === '\t') {this.#emit({type: 'key', key: 'tab'}); continue}
      if (ch === '\x7f' || ch === '\x08') {this.#emit({type: 'key', key: 'backspace'}); continue}
      if (ch === '\r') {if (chunk[i] === '\n') i++; this.#emit({type: 'key', key: 'enter'}); continue}
      if (ch === '\n') {this.#emit({type: 'key', key: 'newline'}); continue}
      const safe = sanitizeLine(ch)
      if (safe) this.#emit({type: 'text', text: safe})
      else this.#emit({type: 'sequence'})
    }
    if (this.#escape === '\x1b') {
      this.#escTimer = setTimeout(() => {
        this.#escTimer = null
        this.#escape = ''
        this.#sequence = '\x1b'
        this.#emit({type: 'key', key: 'escape'})
      }, 25)
      this.#escTimer.unref?.()
    }
  }
}
