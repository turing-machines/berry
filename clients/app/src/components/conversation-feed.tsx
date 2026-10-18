import {useRef, useState, useSyncExternalStore} from 'react'
import {ActivityIndicator, KeyboardAvoidingView, Platform, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {conversationWorking, type Conversation, type MessageView} from '../conversation.ts'
import {readConversationConfigure, readConversationRestart} from '../../../../machine/ports/settings.ts'
import type {Environment} from '../platform/contracts.ts'
import type {Api, ThreadView} from '../../../shared/api.ts'
import {useStyle} from '../ui/style.tsx'
import {ConversationList} from '../platform/conversation-list'
import type {ConversationListHandle} from '../platform/conversation-list.types.ts'
import {messageContent} from '../message-content.ts'
import {Composer, useAttachments} from './composer.tsx'
import {workspaceFiles} from './workspace-pane.tsx'
import {FileDrop, imageFile} from '../platform/file-drop'
import type {Dropped} from '../platform/contracts.ts'
import type {Served} from '../annotation.ts'
import {Message} from './message.tsx'
import {FeedEntry} from './feed-entry.tsx'
import {ActivityMessage, type ActivityState} from './activity-message.tsx'
import {Surface} from './surface.tsx'
import type {SurfaceReference} from '../../../../machine/ui/content.ts'
import {Button} from '../ui/button.tsx'
import {ConversationWelcome} from './conversation-welcome.tsx'
import type {MediaPart} from './attachments.tsx'
import {audioInvitation} from '../../../shared/audio.ts'
import {AudioPanel, AudioInvitation, useAudioConnection} from './audio-panel.tsx'
import {WorkNavigation} from './work-navigation.tsx'
import {displayName} from '../ui/collection.tsx'
import {ThreadAnswerView, ThreadCardView} from './thread-card.tsx'
import type {OpenedReference} from '../ui-reference.ts'
import {threadStatus} from '../presentation.ts'

// Days are told apart by their calendar date and named by one shared format:
// a new format per message made every redraw of a long window slow.
const dayLabel = new Intl.DateTimeFormat(undefined, {year: 'numeric', month: 'short', day: 'numeric'})
const dayOf = (at: number) => {const date = new Date(at); return date.getFullYear() * 10000 + date.getMonth() * 100 + date.getDate()}
// The UI surfaces an answer presents, read once per message.
const presented = new WeakMap<MessageView, readonly string[]>()
const surfacesOf = (message: MessageView) => {
  let surfaces = presented.get(message)
  if (!surfaces) presented.set(message, surfaces = message.role === 'assistant'
    ? (messageContent(message.content, false).presentation?.presentation ?? []).flatMap(item => 'surface' in item ? [item.surface] : []) : [])
  return surfaces
}

export function ConversationFeed({conversation, api, environment, onOpen, onPresent, onReference, newConversation, manage, thread, served}: {
  conversation: Conversation; api: Api; environment: Environment
  // The workspace file a page shown in this window comes from, when that is known.
  served?: Served | undefined
  // A thread of a listed session, as it stands now: one that sent a message
  // here, answered here, or that this conversation handed work to.
  thread?: ((id: string) => ThreadView | undefined) | undefined
  newConversation?: (() => void) | undefined; manage?: (() => void) | undefined
  onOpen(parts: readonly MediaPart[], index: number): void
  onPresent?: ((source: SurfaceReference, title: string) => void) | undefined
  onReference?: ((reference: OpenedReference) => void) | undefined
}) {
  const state = useSyncExternalStore(conversation.subscribe, conversation.snapshot)
  const {color, radius, scaled, font, measure, shadow} = useStyle(), agent = state.agent
  const identity = JSON.stringify([state.machineId, state.generation, state.threadId ?? state.agentId])
  // Initial list geometry belongs to the hydrated reading window. Reconnection
  // of this same conversation keeps its mounted rows and their UI documents.
  const hydrated = useRef<string | undefined>(undefined)
  if (state.status === 'connected') hydrated.current = identity
  const audio = useAudioConnection(api, state.threadId), audioState = audio.state
  const [audioHeight, setAudioHeight] = useState(0)
  const list = useRef<ConversationListHandle>(null)
  const [atBottom, setAtBottom] = useState(!state.anchor && !conversation.hasNewer)
  const [composerHeight, setComposerHeight] = useState(85)
  const attachments = useAttachments(conversation)
  // Streaming and completion occupy the same keyed row, never a footer that
  // disappears while the virtual list measures a newly inserted message.
  const pending = state.pending && !readConversationConfigure(state.pending.content) && !readConversationRestart(state.pending.content)
    && !state.messages.some(message => message.id === state.pending!.id) ? state.pending : undefined
  // A thread's end is its state, which its card here already shows; only a
  // thread without a card in this conversation is named by its end.
  const carded = new Set(state.messages.flatMap(message => message.role === 'thread' ? [message.content.thread] : []))
  const messages = [...state.messages.filter(message => message.role !== 'answer' || message.content.status === undefined || !carded.has(message.content.thread)),
    ...state.preview && state.previewEntry ? [{...state.previewEntry, role: 'assistant' as const, content: state.preview,
      provisional: true, ...(state.previewSource ? {source: state.previewSource} : {})}] : [],
    ...pending ? [{id:pending.id,at:pending.at ?? state.messages.at(-1)?.at ?? 0,position:Number.MAX_SAFE_INTEGER,
      role:'user' as const,content:pending.content,provisional:true}] : [],
  ].sort((a,b)=>a.position-b.position)
  const feedState = {...state, messages}
  const working = conversationWorking(state) && !conversation.hasNewer
  const since = messages.at(-1)?.at
  // An account of work runs from what started it, the person's message or else
  // its own first step, to whatever follows it: never across an earlier answer.
  // It stays open while its turn is unfinished and folds once the reply or the
  // person's next message follows it; the latest one says the work waits on the
  // person while the turn is paused for their answer.
  const spans = new Map<string, {since?: number; until?: number}>(), states = new Map<string, ActivityState>()
  const paused = state.execution?.status === 'running' && state.activity === 'waiting'
  let settled = false, latest = true
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]!
    if (message.role === 'user' || message.role === 'answer' || message.role === 'assistant' && typeof message.content === 'string') {settled = true; continue}
    if (message.role !== 'activity') continue
    const before = messages[index - 1], start = before?.role === 'user' || before?.role === 'answer' ? before.at : message.at, end = messages[index + 1]?.at
    spans.set(message.id, {...(start ? {since: start} : {}), ...(end ? {until: end} : {})})
    states.set(message.id, working && message.id === messages.at(-1)?.id && !state.preview ? 'working' : settled ? 'done' : latest && paused ? 'waiting' : 'open')
    latest = false
  }
  // A conversation another one speaks in is a group chat: the person's own
  // messages stay unnamed, and each run of another speaker's messages, the
  // conversation's own agent included, starts with that speaker's name.
  const speaker = (message: MessageView | undefined) => message?.role === 'user' ? message.sender
    : message?.role === 'assistant' ? '' : undefined
  // A thread is named by the card that handed it work here, else by its agent.
  const cards = new Map(messages.flatMap(message => message.role === 'thread' ? [[message.content.thread, message.content.title] as const] : []))
  const threadName = (id: string): string | undefined => {
    const listed = thread?.(id)
    return cards.get(id) ?? (listed && displayName(listed))
  }
  const names = new Map<string, string>()
  if (messages.some(message => message.role === 'user' && message.sender)) messages.forEach((message, index) => {
    const who = speaker(message)
    if (who !== undefined && who !== speaker(messages[index - 1]))
      names.set(message.id, who ? threadName(who) ?? 'Another conversation' : agent ? displayName(agent) : '')
  })
  const threadState = (id: string) => {const item = thread?.(id); return item && [threadStatus(item).label, item.updatedAt, item.icons?.length]}
  const openThread = (id: string) => onReference && (() => onReference({kind: 'thread', id}))
  // A virtualizer index can lag a replaced history window. Rows find their
  // neighbour by identity, never by index arithmetic against another array.
  const previous = new Map(messages.map((message, index) => [message.id, messages[index - 1]]))
  const revisions = new Map<string, number>()
  for (const message of state.messages) if (message.role === 'assistant' && surfacesOf(message).length) {
    for (const item of messageContent(message.content, false).presentation?.presentation ?? [])
      if ('surface' in item) revisions.set(item.surface, Math.max(revisions.get(item.surface) ?? 0, item.revision))
  }
  const dayBreak = (message: MessageView) => !!message.at && (!previous.get(message.id) || dayOf(previous.get(message.id)!.at) !== dayOf(message.at))
  const failure = !!state.error && <View accessibilityRole="alert" style={{backgroundColor: color.notice, borderRadius: radius(16), padding: scaled(14), gap: scaled(8)}}>
    <Text selectable style={{color: color.noticeInk, fontSize: scaled(13)}}>{state.error}</Text>
    {state.status === 'offline' && <Button label="Reconnect" onPress={() => {void conversation.connect()}} />}
    {!!state.pending && !state.sending && <Button label="Retry delivery" onPress={() => {void conversation.send()}} />}
  </View>
  // Whatever is dropped or pasted anywhere on the conversation is staged into
  // the composer's draft, in order; nothing is sent.
  const machine = state.machineId && state.generation !== undefined ? {machineId: state.machineId, generation: state.generation} : undefined
  const drop = agent?.conversation ? (dropped: Dropped) => {void attachments.add(async () =>
    [...dropped.quotes, ...dropped.files, ...await workspaceFiles(api, dropped.entries, machine), ...await Promise.all(dropped.images.map(imageFile))])} : undefined
  return <FileDrop onDrop={drop} served={served} machine={machine}><KeyboardAvoidingView style={{flex: 1, minWidth: 0, minHeight: 0}} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
    {hydrated.current === identity ? <ConversationList key={identity}
      ref={list} conversation={conversation} state={feedState} inset={composerHeight + 64} onAtBottom={setAtBottom}
      revision={message => JSON.stringify([state.machineId, state.generation, !!onPresent,
        dayBreak(message), names.get(message.id),
        message.role === 'thread' ? threadState(message.content.thread) : message.role === 'answer' ? threadName(message.content.thread) : null,
        message.id === pending?.id ? state.sending : null, states.get(message.id), spans.get(message.id),
        surfacesOf(message).map(surface => revisions.get(surface)),
        message.role === 'assistant' && message.source && audioInvitation(message.content) ? audioState : null])}
      header={state.loadingHistory ? <ActivityIndicator color={color.muted} /> : null}
      empty={<ConversationWelcome state={state} conversation={conversation} />}
      renderItem={message => <View testID="conversation-message" {...{dataSet: {messageId: message.id, position: String(message.position), imported: message.inert ? 'true' : undefined,
        transcript: message.transcript?.reference, ordinal: message.transcript ? String(message.transcript.ordinal) : undefined}}} style={{marginBottom: scaled(8), minWidth: 0}}>
        {dayBreak(message) && <Text style={{textAlign: 'center', color: color.muted, fontSize: scaled(12), marginVertical: scaled(16)}}>{dayLabel.format(message.at)}</Text>}
        {!!names.get(message.id) && <Text style={{color: color.secondary, fontSize: scaled(12), fontWeight: font.weight.semibold, marginBottom: scaled(4)}}>{names.get(message.id)}</Text>}
        <FeedEntry mine={message.role === 'user' && !message.sender} at={message.role === 'activity' || message.provisional || !message.at ? undefined : message.at} status={message.id===pending?.id ? state.sending ? 'Sending…' : 'Delivery unconfirmed' : message.role === 'user' && message.surface ? 'Sent through an interface'
          : message.role === 'user' && message.forwarded ? 'Forwarded from a conversation' : undefined} text={!message.provisional && (message.role === 'user' || message.role === 'assistant') ? message.inert && typeof message.content === 'string' ? message.content : messageContent(message.content, message.role === 'user').text : undefined}>
        {message.role === 'activity' ? <ActivityMessage entries={message.content} state={states.get(message.id) ?? 'done'} {...spans.get(message.id)}
            question={source => <Surface key={`${state.machineId}/${state.generation}/${source.surface}/${source.revision}`} api={api} source={source}
              identity={environment.identity} conversation onReference={onReference} onOpen={onOpen} />} />
          : message.role === 'history' ? <Text style={{color: color.secondary, fontSize: scaled(12)}}>{message.notice}</Text>
          : message.role === 'navigation' ? <WorkNavigation api={api} conversation={conversation} messageId={message.id} navigation={message.content} onReference={onReference} />
          : message.role === 'thread' ? <ThreadCardView card={message.content} thread={thread?.(message.content.thread)} open={openThread(message.content.thread)} />
          : message.role === 'answer' ? <ThreadAnswerView answer={message.content} title={threadName(message.content.thread) ?? 'Thread'}
            open={openThread(message.content.thread)} onOpen={onOpen} api={api} />
          : message.role === 'scheduled' ? <View style={{gap: scaled(4)}}><Text style={{color: color.secondary, fontSize: scaled(12)}}>Scheduled input</Text>
            <Message value={message.content} mine onOpen={onOpen} api={api} /></View>
          : message.role === 'assistant' && message.source && audioInvitation(message.content) ? <AudioInvitation audio={audio} source={message.source} />
          : message.role === 'user' && message.sender ? <Message value={message.content} mine={false} onOpen={onOpen} />
          : <Message value={message.content} mine={message.role === 'user'} provisional={!!message.provisional} inert={!!message.inert} onOpen={onOpen} api={api} source={message.source}
            renderSurface={(source, index, onReady) => <Surface key={`${state.machineId}/${state.generation}/${message.id}/${index}/${source.surface}/${source.revision}`}
              api={api} source={source} identity={environment.identity} conversation historical={(revisions.get(source.surface) ?? source.revision) > source.revision} onReference={onReference} onOpen={onOpen} onReady={onReady}
              onPresent={onPresent && (title => onPresent(source, title))}
              autoOpen={() => conversation.claimPresentation(message.id, index)} />} />}
        </FeedEntry>
      </View>}
      footer={<View style={{gap: scaled(10)}}>
        {state.status === 'offline' && !state.error && <Text style={{color: color.muted, fontSize: scaled(12)}}>Connection interrupted. Reconnecting automatically…</Text>}
        {working && !state.preview && state.messages.at(-1)?.role !== 'activity' && <ActivityMessage entries={[]} state="working" since={since} />}
        {failure}
      </View>} /> : <View style={{flex: 1, alignItems: 'center', justifyContent: 'center', padding: scaled(18)}}>{failure || <ActivityIndicator color={color.muted} />}</View>}
    {audioState && <View onLayout={event => setAudioHeight(event.nativeEvent.layout.height)}
      style={{marginBottom: agent?.conversation ? composerHeight : 0, width: '100%', maxWidth: measure.contentWidth, alignSelf: 'center'}}>
      <AudioPanel state={audioState} mute={audio.mute} close={audio.close} />
    </View>}
    {(!atBottom || conversation.hasNewer) && <View style={{position: 'absolute', bottom: composerHeight + (audioState ? audioHeight : 0) + scaled(7), alignSelf: 'center', backgroundColor: color.surface, borderRadius: radius(22),
      borderWidth: 1, borderColor: color.border, boxShadow: shadow(3, 10)}}>
      <Button label="Latest messages" icon="down" compact disabled={!!state.loadingHistory} onPress={() => {void list.current?.latest()}} />
    </View>}
    {agent?.conversation && <Composer conversation={conversation} state={state} environment={environment} attachments={attachments} onHeight={setComposerHeight}
      newConversation={newConversation} manage={manage} />}
  </KeyboardAvoidingView></FileDrop>
}
