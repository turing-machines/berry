import {memo, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState} from 'react'
import {createRoot} from 'react-dom/client'
import {createPortal} from 'react-dom'
import {browserSession, completedValue, retryMessage} from '@berry/sdk'
import {applicationStyles, AttachmentStrip, Button, FileCard, MessageComposer, ProgressIndicator, StyleProvider, useStyle, useStyleSettings} from '@berry/ui'
import {compressedArticleAssets, Article, attachmentInfo, FileDialog, isMediaPart, messageContent, retainedMedia, useFilePicker, VisualFile} from '@berry/ui/web'

const {api, session} = browserSession() ?? {}
const preferences = {
  async read(key) {return localStorage.getItem('berry.research.' + key)},
  async write(key, value) {localStorage.setItem('berry.research.' + key, value)},
}

function Appearance() {
  const {theme} = useStyle(), {setMode, error} = useStyleSettings()
  return <div className="appearance" role="group" aria-label="Appearance">
    {['light', 'dark'].map(mode => <Button key={mode} label={mode === 'light' ? 'Light' : 'Dark'}
      icon={'theme-' + mode} iconOnly selected={theme === mode} onPress={() => setMode(mode)} />)}
    {error && <span role="alert">{error}</span>}
  </div>
}

function observe(turns, event) {
  if (event.type === 'input') {
    const {text, parts} = messageContent(event.value, true)
    return [...turns, {position: event.position, text, files: parts.filter(isMediaPart), activity: []}]
  }
  if (event.type !== 'output' && event.type !== 'retry') return turns
  // Queued inputs may appear in History before the previous report is delivered.
  const index = turns.findIndex(turn => turn.report === undefined)
  if (event.type === 'retry' && index < 0) return turns
  const turn = turns[index] ?? {position: event.position, files: [], activity: []}
  const value = event.value
  let update
  if (event.type === 'output' && typeof value === 'string') update = {report: value}
  else {
    const line = event.type === 'retry' ? retryMessage(value) : value?.progress
    if (typeof line !== 'string' || !line) return turns
    update = {activity: [...turn.activity, line]}
  }
  return index < 0 ? [...turns, {...turn, ...update}] : turns.map((item, i) => i === index ? {...turn, ...update} : item)
}

const Report = memo(function Report({text, files, position, loadAsset}) {
  const attachments = useMemo(() => files.map(part => 'file' in part ? retainedMedia(api, part, {sessionId: session, position}) : part), [files, position])
  function download() {
    const url = URL.createObjectURL(new Blob([text], {type: 'text/markdown;charset=utf-8'}))
    const link = document.createElement('a')
    link.href = url
    link.download = (text.split('\n', 1)[0].replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 80) || 'research-report') + '.md'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return <section aria-label="Research report"><div className="report"><Article text={text} loadAsset={loadAsset} attachments={attachments} /></div>
    <Button label="Download Markdown" onPress={download} /></section>
})

function Research({loadAsset}) {
  const [turns, dispatch] = useReducer(observe, [])
  const [text, setText] = useState(''), picker = useFilePicker()
  const [status, setStatus] = useState(api ? '' : 'Open the private session link supplied by Berry.')
  const [closed, setClosed] = useState(!api), [sending, setSending] = useState(false), [opened, open] = useState(null)
  const pending = useRef(), writing = useRef(false)
  const active = turns.findIndex(turn => turn.report === undefined)
  const editable = !closed && !sending
  const followEnd = useRef(true)
  useEffect(() => {
    const onScroll = () => {followEnd.current = document.documentElement.scrollHeight - window.scrollY - window.innerHeight < 64}
    window.addEventListener('scroll', onScroll, {passive: true})
    return () => window.removeEventListener('scroll', onScroll)
  }, [])
  useLayoutEffect(() => {
    if (active >= 0 && followEnd.current) window.scrollTo({top: document.documentElement.scrollHeight})
  }, [turns, active])
  useEffect(() => {
    if (!api) return
    const lifetime = new AbortController()
    const abort = () => lifetime.abort()
    window.addEventListener('pagehide', abort, {once: true})
    async function follow() {
      for await (const event of api.streamSessionEvents(session, {includeInput: true}, lifetime.signal)) {
        if (event.type === 'outcome') {
          setClosed(true)
          completedValue(event.value)
          setStatus('Session closed.')
          return
        } else {
          if (event.type === 'input' || event.type === 'output') setStatus('')
          dispatch(event)
        }
      }
      throw new Error('Session disconnected. Reload to reconnect.')
    }
    follow().catch(error => {if (!lifetime.signal.aborted) {setClosed(true); setStatus(error.message)}})
    return () => {window.removeEventListener('pagehide', abort); abort()}
  }, [])
  async function send() {
    if (!editable || writing.current) return
    const body = text.trim(), files = picker.files
    if (!body && !files.length) return
    if (pending.current?.body !== body || pending.current.files !== files)
      pending.current = {body, files, requestId: crypto.randomUUID()}
    writing.current = true
    setSending(true)
    setStatus('')
    try {
      await api.writeSessionInput(session, {...picker.messageInput(body), requestId: pending.current.requestId}, AbortSignal.timeout(30000))
      pending.current = null
      setText('')
      picker.clear()
    } catch (error) {setStatus(error.message + ' You can retry this message.')}
    finally {writing.current = false; setSending(false)}
  }
  return <>
    {createPortal(<Appearance />, document.getElementById('appearance'))}
      {turns.map((turn, index) => <article key={turn.position}>
        {turn.text && turn.report === undefined && <p className="question">{turn.text}</p>}
        {turn.files.length > 0 && <div className="files">{turn.files.map((part, index) =>
          <FileCard key={index} part={part} onOpen={() => open('file' in part ? retainedMedia(api, part, {sessionId: session, position: turn.position}) : part)} />)}</div>}
        {turn.activity.length > 0 && <details key={turn.report === undefined ? 'active' : 'complete'} open={turn.report === undefined}><summary>Research activity ({turn.activity.length})</summary><div role="log" aria-label="Research activity" aria-relevant="additions">
          <ol className="activity">{turn.activity.map((line, i) => <li key={i}>{line}</li>)}</ol>
        </div></details>}
        {!closed && index === active && <div className="busy"><ProgressIndicator size="large" label="Research in progress" />Researching…</div>}
        {turn.report !== undefined && <Report text={turn.report} files={turn.files} position={turn.position} loadAsset={loadAsset} />}
      </article>)}
      <div className="compose">
        <input {...picker.inputProps} disabled={!editable} />
        <MessageComposer identity={session} editable={editable} draft={{text, parts: picker.parts}} edit={draft => setText(draft.text)}
          send={send} attach={picker.pick} remove={picker.remove} attachments={<AttachmentStrip parts={picker.parts}
            onOpen={index => open(picker.parts[index])} onRemove={editable ? picker.remove : undefined} />} />
        {sending && active < 0 && <div className="busy"><ProgressIndicator size="small" label="Sending message" />Sending…</div>}
        {status && <p role="status">{status}</p>}
      </div>
    {opened && <FileDialog part={opened} close={() => open(null)}>{part => {
      const {kind, visual} = attachmentInfo(part)
      return visual || kind === 'audio' ? <VisualFile part={part} kind={kind} fit /> : <FileCard part={part} />
    }}</FileDialog>}
  </>
}

const loadAsset = compressedArticleAssets(location.href)
createRoot(document.getElementById('root')).render(<StyleProvider styles={applicationStyles} storage={preferences}><Research loadAsset={loadAsset} /></StyleProvider>)
