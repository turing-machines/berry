import {pathToFileURL} from 'node:url'
import {Box, Text, createElement as h, render, useApp, useEffect, useInput, useState} from './ink.mjs'

// The launcher supplies @berry/sdk and scoped session access. This presentation
// renders with Ink while delegating session transport and sanitization to the SDK.
const {completedValue, retryMessage, sanitizeLine, terminalFrames, terminalSession} = await import(pathToFileURL(process.env.BERRY_SDK_MODULE).href)
const session = terminalSession()
// Keystrokes can arrive between frames. Each edit consumes the preceding
// edit synchronously, including when Enter arrives before React repaints.
let draft = ''
const screen = process.stdout

function Chat() {
  const {exit} = useApp()
  const [messages, setMessages] = useState([])
  const [visibleDraft, displayDraft] = useState(draft)
  const [notice, setNotice] = useState('')
  const [status, setStatus] = useState('')
  const [offset, setOffset] = useState(0)
  const [rows, setRows] = useState(screen.rows)
  const page = Math.max(1, rows - 6)

  useEffect(() => {
    const resized = () => setRows(screen.rows)
    screen.on('resize', resized)
    async function observe() {
      // Both speakers appear here after the runtime accepts their port values.
      for await (const frame of terminalFrames(screen.rows, session.stream)) {
        const messages = []
        for (const event of frame) {
          if (event.type === 'outcome') completedValue(event.value)
          if (event.type === 'retry') setNotice(retryMessage(event.value))
          if (event.type === 'telemetry') setStatus(event.value.status === 'running' ? 'Working…' : '')
          if ((event.type === 'input' || event.type === 'output') && typeof event.value === 'string') {
            messages.push({id: event.position, role: event.type === 'input' ? 'user' : 'assistant', text: sanitizeLine(event.value)})
          }
        }
        if (messages.length) {
          setNotice('')
          setMessages(previous => previous.concat(messages).slice(-200))
          setOffset(0)
        }
      }
    }
    observe().then(() => exit(), error => {if (!session.signal.aborted) exit(error)})
    return () => {screen.off('resize', resized); session.dispose()}
  }, [exit])

  function setDraft(value) {
    draft = value
    displayDraft(value)
  }
  useInput((text, key) => {
    if (key.ctrl && (text === 'd' || text === 'c')) {exit(); return}
    if (key.pageUp || key.pageDown) {
      setOffset(current => Math.max(0, Math.min(messages.length - 1, current + (key.pageUp ? page : -page))))
      return
    }
    if (key.backspace || key.delete) {setDraft(Array.from(draft).slice(0, -1).join('')); return}
    if (key.ctrl && text === 'u') {setDraft(''); return}
    if (key.ctrl || key.meta || key.escape) return
    // A paste may put text and Enter in one read. Only complete lines become
    // session input. The port observation supplies the confirmed line.
    const parts = (draft + (key.return ? '\n' : text)).split(/\r\n|\r|\n/)
    for (const line of parts.slice(0, -1)) if (line.trim()) {
      void session.send(line).catch(error => {if (!session.signal.aborted) exit(error)})
    }
    setDraft(sanitizeLine(parts.at(-1)))
  })

  const end = messages.length - offset
  return h(Box, {flexDirection: 'column', height: Math.max(4, rows - 1)},
    h(Text, {bold: true, color: 'cyan'}, 'Berry Chat'),
    h(Box, {borderStyle: 'round', flexDirection: 'column', flexGrow: 1, justifyContent: 'flex-end', overflowY: 'hidden', paddingX: 1},
      ...messages.slice(Math.max(0, end - page), end).map(({id, role, text}) =>
        h(Text, {key: id, flexShrink: 0}, h(Text, {bold: true, color: role === 'user' ? 'cyan' : 'green'},
          role === 'user' ? 'You: ' : 'Assistant: '), text))),
    h(Text, {wrap: 'truncate-start'}, '> ', visibleDraft, h(Text, {inverse: true}, ' ')),
    h(Text, {dimColor: true}, notice || status || 'Enter sends · PgUp/PgDn scroll · Ctrl+] leaves the viewer'))
}

screen.write('\x1b[?1049h\x1b[2J\x1b[H')
let failure
try {
  const app = render(h(Chat), {patchConsole: false})
  await app.waitUntilExit()
} catch (error) {
  failure = sanitizeLine(error.message)
  process.exitCode = 1
} finally {
  screen.write('\x1b[?25h\x1b[?1049l')
  session.dispose()
}
if (failure) process.stderr.write(failure + '\n')
