import {StrictMode, useRef, useState} from 'react'
import {createRoot} from 'react-dom/client'
import {ThemeProvider, useTheme} from '../../clients/app/src/ui/theme.tsx'
import {TextField} from '../../clients/app/src/ui/text-field.tsx'
import {useResource} from '../../clients/app/src/resource.ts'

const audit = window.audit = {writes: [], stored: null, streams: []}
const storage = {
  read: async () => null,
  write: (_key, value) => new Promise(resolve => audit.writes.push({value, finish() {audit.stored = value; resolve()}})),
}
const api = {async *observe(_name, signal) {
  const next = Promise.withResolvers()
  audit.streams.push({push: next.resolve, signal})
  const item = await next.promise
  yield item
  if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, {once: true}))
}}
const first = value => ({first: value})
const second = value => ({second: value})

function Example() {
  const theme = useTheme(), field = useRef(null)
  const [text, setText] = useState(''), [disabled, setDisabled] = useState(false), [reader, setReader] = useState(false)
  const observation = useResource(api, 'fixture', true, reader ? second : first)
  return <main style={{maxWidth: 400, padding: 20, margin: 'auto', background: theme.color.ground}}>
    <TextField ref={field} label="Access code" accessibilityLabel="Access code" value={text} onChangeText={setText}
      description="Enter three characters." error={text && text.length !== 3 ? 'Use exactly three characters.' : undefined}
      editable={!disabled} secureTextEntry autoComplete="off" />
    <TextField accessibilityLabel="Comment" multiline description="Optional note." />
    <button onClick={() => field.current.focus()}>Focus code</button>
    <button onClick={() => setDisabled(value => !value)}>Toggle editing</button>
    <button onClick={() => theme.setMode('dark')}>Dark</button>
    <button onClick={() => theme.setMode('light')}>Light</button>
    <button onClick={() => setReader(true)}>Replace reader</button>
    <output data-testid="mode">{theme.mode}</output>
    <output data-testid="observed">{JSON.stringify(observation.value ?? null)}</output>
  </main>
}
createRoot(document.getElementById('root')).render(<StrictMode><ThemeProvider storage={storage}><Example /></ThemeProvider></StrictMode>)
