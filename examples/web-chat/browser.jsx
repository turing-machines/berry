import {memo, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {createRoot} from 'react-dom/client'
import {browserSession, completedValue, retryMessage} from '@berry/sdk'
import {applicationStyles, AttachmentStrip, MessageComposer, StyleProvider} from '@berry/ui'
import {AttachmentGallery, FeedContent, FeedEntry, isMediaPart, LinkDestinations, linkTarget, MessageBubble, messageContent, readPublication, useFilePicker} from '@berry/ui/web'
import {AttachmentMedia, FileOrigin, OpenAttachment} from './attachments.jsx'
import {Publication} from './publication.jsx'

const {api, session} = browserSession() ?? {}

function resolveLink(href) {
  const target = linkTarget(href)
  if (target?.kind === 'web' || target?.kind === 'email') return {title: href, address: href,
    open: () => window.open(target.href, '_blank', 'noopener,noreferrer')}
}

const Message = memo(function Message({event, open}) {
  const mine = event.type === 'input'
  const origin = useMemo(() => ({api, source: {sessionId: session, position: event.position}}), [event.position])
  if (!mine && typeof event.value?.progress === 'string') return <p className="progress">{event.value.progress}</p>
  const publication = !mine && readPublication(event.value)
  const {text, parts} = publication ? {text: '', parts: []} : messageContent(event.value, mine)
  const files = parts.filter(isMediaPart)
  return <article className={'entry ' + (mine ? 'user' : 'assistant')} aria-label={mine ? 'You' : 'Berry'}>
    <FileOrigin.Provider value={origin}><FeedEntry mine={mine} text={text}><FeedContent>
      {publication && <Publication publication={publication} />}
      {text && <MessageBubble text={text} mine={mine} diagrams={false} />}
      {!!files.length && <AttachmentGallery parts={files} renderMedia={AttachmentMedia} onOpen={index => open({part: files[index], origin})} />}
    </FeedContent></FeedEntry></FileOrigin.Provider>
  </article>
})

function Chat() {
  const [events, setEvents] = useState([]), [text, setText] = useState('')
  const {files, parts, inputProps, pick, remove, clear, messageInput} = useFilePicker()
  const [opened, open] = useState(null), [busy, setBusy] = useState(false), [closed, setClosed] = useState(false)
  const [status, setStatus] = useState(api ? '' : 'Open the private link supplied by the host to send a message.')
  const log = useRef(null), pending = useRef(null), sending = useRef(false)
  const editable = !!api && !closed && !busy
  useEffect(() => {
    if (!api) return
    const lifetime = new AbortController()
    const abort = () => lifetime.abort()
    window.addEventListener('pagehide', abort, {once: true})
    let finished = false
    async function observe() {
      try {
        for await (const event of api.streamSessionEvents(session, {includeInput: true}, lifetime.signal)) {
          if (event.type === 'input' || event.type === 'output') {
            setEvents(previous => [...previous, event])
            setStatus('')
          } else if (event.type === 'retry') setStatus(retryMessage(event.value))
          else if (event.type === 'outcome') {
            finished = true
            setClosed(true)
            completedValue(event.value)
            setStatus('Session completed.')
          }
        }
        if (!finished) throw new Error('Session disconnected')
      } catch (error) {
        if (!lifetime.signal.aborted) {
          setClosed(true)
          setStatus(error.message + (finished ? '' : ' Reload to reconnect.'))
        }
      }
    }
    void observe()
    return () => {
      window.removeEventListener('pagehide', abort)
      abort()
    }
  }, [])
  useLayoutEffect(() => {log.current?.lastElementChild?.scrollIntoView({block: 'nearest'})}, [events])
  async function send() {
    if (!editable || sending.current) return
    sending.current = true
    setBusy(true)
    setStatus('')
    const body = text.trim()
    // The same draft retries the same request after a lost acknowledgement.
    if (pending.current?.text !== body || pending.current.files !== files)
      pending.current = {text: body, files, request: crypto.randomUUID()}
    try {
      await api.writeSessionInput(session, {...messageInput(body), requestId: pending.current.request}, AbortSignal.timeout(25000))
      pending.current = null
      setText('')
      clear()
    } catch (error) {
      setStatus(error.message + ' You can send the message again.')
    } finally {
      sending.current = false
      setBusy(false)
    }
  }
  return <main id="chat">
    <header className="masthead"><strong>Berry</strong><span>Web chat</span></header>
    <section className="conversation" aria-label="Conversation"><div className="column">
      {!events.length && <h1 className="empty">What's on your mind?</h1>}
      <div id="messages" role="log" aria-live="polite" ref={log}>
        {events.map((event, index) => <Message key={index} event={event} open={open} />)}
      </div>
    </div></section>
    <footer><div className="column"><p id="status" role="status">{status || (busy ? 'Sending…' : '')}</p>
      <input {...inputProps} disabled={!editable} />
      <MessageComposer identity={session} editable={editable}
        draft={{text, parts}} edit={draft => setText(draft.text)} send={send} attach={pick}
        remove={remove} attachments={<AttachmentStrip parts={parts} onRemove={editable ? remove : undefined}
          onOpen={editable ? index => open({part: parts[index]}) : undefined} />} />
    </div></footer>
    {opened && <FileOrigin.Provider value={opened.origin}><OpenAttachment part={opened.part} close={() => open(null)} /></FileOrigin.Provider>}
  </main>
}

createRoot(document.getElementById('root')).render(<StyleProvider styles={applicationStyles}>
  <LinkDestinations.Provider value={resolveLink}><Chat /></LinkDestinations.Provider>
</StyleProvider>)
