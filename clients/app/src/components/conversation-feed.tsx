import {createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react'
import {ActivityIndicator, FlatList, KeyboardAvoidingView, Platform, Text, View, type LayoutChangeEvent, type StyleProp, type ViewStyle} from 'react-native'
import {selectedAgent, type Conversation, type MessageView, type ReadingAnchor, type Snapshot} from '../conversation.ts'
import type {Environment} from '../platform/contracts.ts'
import type {Api} from '../../../shared/api.ts'
import {metrics, useTheme} from '../theme.tsx'
import {setStringAsync} from '../platform/clipboard.ts'
import {readingAnchor, readingLayout, readingEnd, useReadingGesture} from '../platform/reading'
import {readContent} from '../../../../machine/ports/content.ts'
import {Composer} from './composer.tsx'
import {Message} from './message.tsx'
import {Progress} from './progress.tsx'
import {Surface} from './surface.tsx'
import {Button} from './button.tsx'
import {ConversationWelcome} from './conversation-welcome.tsx'
import type {MediaPart} from './attachments.tsx'
import {audioInvitation, type AudioSource, type AudioState} from '../../../shared/audio.ts'
import {AudioUse, audioSupported} from '../platform/audio'
import {AudioPanel} from './audio-panel.tsx'

type RowLayout = {y: number; height: number}
const Layouts = createContext<(id: string, layout: RowLayout | null) => void>(() => {})
// Measure the list's cells, not a message's nested content: their offsets share
// the scroll view's coordinate system even when earlier rows are virtualized.
function Cell({children, item, style, onLayout, onFocusCapture}: {
  children: ReactNode; item: MessageView; style: StyleProp<ViewStyle>
  onLayout?: ((event: LayoutChangeEvent) => void) | undefined
  onFocusCapture?: ((event: FocusEvent) => void) | undefined
}) {
  const report = useContext(Layouts)
  useEffect(() => () => report(item.id, null), [report, item.id])
  return <View style={style} {...{onFocusCapture}} onLayout={event => {
    onLayout?.(event); report(item.id, event.nativeEvent.layout)
  }}>{children}</View>
}

const day = (at: number) => new Date(at).toLocaleDateString(undefined, {year: 'numeric', month: 'short', day: 'numeric'})

function MessageActions({message}: {message: MessageView}) {
  const {color} = useTheme(), [result, setResult] = useState('')
  if (message.role === 'progress') return null
  const copy = async () => {
    try {
      const parts = readContent(message.content)?.parts
      const text = parts ? parts.flatMap(part => 'text' in part ? [part.text] : []).join('\n')
        : typeof message.content === 'string' ? message.content : JSON.stringify(message.content, null, 2)
      setResult(await setStringAsync(text) ? 'Copied' : 'Select the message to copy it.')
    } catch {setResult('Could not copy. Select the message to copy it.')}
  }
  return <View style={{flexDirection: 'row', justifyContent: message.role === 'user' ? 'flex-end' : 'flex-start', alignItems: 'center', gap: 3}}>
    <Text style={{fontSize: 11, color: color.muted}}>{new Date(message.at).toLocaleTimeString(undefined, {hour: '2-digit', minute: '2-digit'})}</Text>
    <Button label="Copy message" compact icon="copy-outline" onPress={() => {void copy()}} />
    {!!result && <Text accessibilityLiveRegion="polite" style={{fontSize: 11, color: color.secondary}}>{result}</Text>}
  </View>
}

export function ConversationFeed({conversation, state, api, environment, onOpen}: {
  conversation: Conversation; state: Snapshot; api: Api; environment: Environment
  onOpen(parts: readonly MediaPart[], index: number): void
}) {
  const {color} = useTheme(), agent = selectedAgent(state)
  const audio = useRef<AudioUse | undefined>(undefined)
  const [audioState, setAudioState] = useState<AudioState>()
  const [audioHeight, setAudioHeight] = useState(0)
  useEffect(() => {
    setAudioState(undefined)
    return () => {const use = audio.current; audio.current = undefined; void use?.close()}
  }, [api, state.instanceId])
  const connectAudio = (source: AudioSource) => {
    if (!audioSupported() || audio.current && audio.current.state.phase !== 'ended') return
    const use = new AudioUse(api, source, next => {if (audio.current === use) setAudioState(next)})
    audio.current = use
    setAudioState({phase: 'starting', muted: false, message: 'Checking audio invitation…', remote: 'not-requested'})
    void use.start()
  }
  const list = useRef<FlatList<MessageView>>(null), rows = useRef(new Map<string, RowLayout>())
  const windowStart = useRef(state.history?.start)
  if (windowStart.current !== state.history?.start) {rows.current.clear(); windowStart.current = state.history?.start}
  const current = useRef(state); current.current = state
  const followRequest = useRef(state.followRequest)
  const following = useRef(!state.anchor && !conversation.hasNewer), restoring = useRef<ReadingAnchor | null>(state.anchor ?? null)
  const gesture = useReadingGesture(list, () => {restoring.current = null; following.current = false})
  const position = useRef(0), size = useRef({height: 0, viewport: 0}), frame = useRef<number | undefined>(undefined)
  const [atBottom, setAtBottom] = useState(following.current), [composerHeight, setComposerHeight] = useState(85)
  const working = state.execution?.status === 'running' && !conversation.hasNewer
  const remember = () => {
    if (restoring.current || current.current.loadingHistory) return
    const measured = readingAnchor(list)
    if (measured) {conversation.remember(measured); return}
    const visible = current.current.messages.find(message => {
      const row = rows.current.get(message.id)
      return row && row.y <= position.current + 1 && row.y + row.height > position.current + 1
    })
    if (visible) conversation.remember({id: visible.id, position: visible.position,
      offset: Math.max(0, position.current - rows.current.get(visible.id)!.y)})
  }
  const settle = () => {
    if (frame.current !== undefined) return
    frame.current = requestAnimationFrame(() => {
      frame.current = undefined
      const anchor = restoring.current
      if (anchor) {
        const row = readingLayout(list, anchor.id) ?? rows.current.get(anchor.id)
        if (row) {
          position.current = Math.max(0, row.y + Math.min(anchor.offset, Math.max(0, row.height - 1)))
          list.current?.scrollToOffset({offset: position.current, animated: false})
        } else {
          const index = current.current.messages.findIndex(message => message.id === anchor.id)
          if (index >= 0 && rows.current.size) list.current?.scrollToIndex({index, viewOffset: -anchor.offset, animated: false})
        }
      } else if (following.current) {
        const end = readingEnd(list)
        position.current = end ?? Math.max(0, size.current.height - size.current.viewport)
        if (end === undefined) list.current?.scrollToEnd({animated: false})
      }
    })
  }
  const report = useRef<(id: string, layout: RowLayout | null) => void>(() => {})
  // The callback remains stable for FlatList; all changing state is held in refs.
  report.current = (id, layout) => {
    if (layout) {rows.current.set(id, layout); settle(); if (!following.current) remember()}
    else rows.current.delete(id)
  }
  const reportLayout = useRef((id: string, layout: RowLayout | null) => report.current(id, layout)).current
  useLayoutEffect(() => {
    if (state.loadingHistory) return
    const ids = new Set(state.messages.map(message => message.id))
    for (const id of rows.current.keys()) if (!ids.has(id)) rows.current.delete(id)
    const submitted = followRequest.current !== state.followRequest
    followRequest.current = state.followRequest
    // A layout callback may have recorded a bookmark between send and commit.
    // The explicit submission takes precedence over that older measurement.
    const anchor = submitted ? null : state.anchor
    if (submitted) conversation.remember(null)
    const index = anchor ? state.messages.findIndex(message => message.id === anchor.id) : -1
    restoring.current = index >= 0 ? anchor! : null
    following.current = !anchor && !conversation.hasNewer
    setAtBottom(following.current)
    if (index >= 0) list.current?.scrollToIndex({index, viewOffset: -anchor!.offset, animated: false})
    else if (!following.current) {position.current = 0; list.current?.scrollToOffset({offset: 0, animated: false})}
    settle()
  }, [state.history?.start, state.loadingHistory, state.followRequest])
  useLayoutEffect(() => () => {if (frame.current !== undefined) cancelAnimationFrame(frame.current)}, [])
  const latest = async () => {
    restoring.current = null; following.current = true; setAtBottom(true); conversation.remember(null)
    if (conversation.hasNewer) await conversation.history('latest')
    settle()
  }
  return <KeyboardAvoidingView style={{flex: 1, minWidth: 0, minHeight: 0}} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
    <Layouts.Provider value={reportLayout}>
    <FlatList ref={list} data={state.messages} keyExtractor={message => message.id} CellRendererComponent={Cell}
      accessibilityLabel="Conversation history" testID="conversation-history" style={{flex: 1}}
      initialNumToRender={12} maxToRenderPerBatch={12} windowSize={5} removeClippedSubviews={false}
      keyboardShouldPersistTaps="handled" scrollEventThrottle={16}
      contentContainerStyle={{width: '100%', maxWidth: metrics.contentWidth, alignSelf: 'center', paddingHorizontal: 18,
        paddingTop: 12, paddingBottom: composerHeight + 64}}
      onScrollToIndexFailed={({index, averageItemLength}) => {
        if (restoring.current) list.current?.scrollToOffset({offset: averageItemLength * index, animated: false})
      }}
      {...gesture}
      onScroll={({nativeEvent: {contentOffset, contentSize, layoutMeasurement}}) => {
        const atEnd = contentSize.height - layoutMeasurement.height - contentOffset.y <= 3
        if (restoring.current) return
        // Layout, virtualization and a shrinking pending footer also emit scroll
        // events. Only a reading gesture can interrupt following the latest input.
        if (atEnd || !following.current) {
          following.current = atEnd && !conversation.hasNewer
          setAtBottom(following.current)
        }
        position.current = contentOffset.y
        if (following.current && !atEnd) settle()
        if (following.current) conversation.remember(null); else remember()
      }}
      onContentSizeChange={(_width, height) => {size.current.height = height; settle()}}
      onLayout={event => {size.current.viewport = event.nativeEvent.layout.height; settle()}}
      ListHeaderComponent={state.history && state.history.start > 0 ? <View style={{alignItems: 'center', marginBottom: 12}}>
        <Button label={state.loadingHistory ? 'Loading messages…' : 'Earlier messages'} disabled={!!state.loadingHistory} icon="arrow-up"
          onPress={() => {remember(); void conversation.history('older')}} />
        {state.history.partial && <Text style={{color: color.secondary, fontSize: 12, textAlign: 'center'}}>This is a section of a longer conversation. Earlier messages shows what came before.</Text>}
      </View> : null}
      ListEmptyComponent={<ConversationWelcome state={state} conversation={conversation} />}
      renderItem={({item: message, index}) => <View testID="conversation-message" {...{dataSet: {messageId: message.id, position: String(message.position)}}} style={{marginBottom: 8, minWidth: 0}}>
        {(!index || day(state.messages[index - 1]!.at) !== day(message.at)) && <Text style={{textAlign: 'center', color: color.muted, fontSize: 12, marginVertical: 16}}>{day(message.at)}</Text>}
        {message.role === 'progress' ? <Progress lines={message.content} working={working && index === state.messages.length - 1 && !state.preview} />
          : message.role === 'assistant' && message.source && audioInvitation(message.content) ? <View style={{padding: 12, gap: 8}}>
            <Text style={{color: color.ink}}>Audio invitation</Text>
            <Text style={{color: color.secondary}}>{audioSupported() ? 'Connect your microphone and speakers while this session is available.' : 'Audio capture is unavailable on this client.'}</Text>
            <Button label="Connect audio" disabled={!audioSupported() || !!audioState && audioState.phase !== 'ended'} onPress={() => connectAudio(message.source!)} />
          </View> : <Message value={message.content} mine={message.role === 'user'} onOpen={onOpen} api={api} source={message.source}
            renderSurface={(source, index) => <Surface key={`${state.machineId}/${state.generation}/${message.id}/${index}/${source.surface}/${source.revision}`}
              api={api} source={source} identity={environment.identity} conversation autoOpen={() => conversation.claimPresentation(message.id, index)} />} />}
        <MessageActions message={message} />
      </View>}
      ListFooterComponent={<View style={{gap: 10}}>
        {conversation.hasNewer && <Button label={state.loadingHistory ? 'Loading messages…' : 'Later messages'} disabled={!!state.loadingHistory} icon="arrow-down"
          onPress={() => {remember(); void conversation.history('newer')}} />}
        {state.pending && !state.messages.some(message => message.id === state.pending!.id) && <View style={{gap: 5, alignItems: 'flex-end'}}>
          <Message value={state.pending.content} mine provisional onOpen={onOpen} /><Text style={{color: color.muted, fontSize: 11}}>{state.sending ? 'Sending…' : 'Delivery unconfirmed'}</Text>
        </View>}
        {!!state.preview && <Message value={state.preview} mine={false} provisional onOpen={onOpen} api={api} source={state.previewSource} renderSurface={() => null} />}
        {state.status === 'offline' && !state.error && <Text style={{color: color.muted, fontSize: 12}}>Connection interrupted. Reconnecting automatically…</Text>}
        {working && !state.preview && state.messages.at(-1)?.role !== 'progress' && <ActivityIndicator accessibilityLabel="Working" color={color.accent} style={{alignSelf: 'flex-start', padding: 15}} />}
        {!!state.error && <View accessibilityRole="alert" style={{backgroundColor: color.notice, borderRadius: 16, padding: 14, gap: 8}}>
          <Text selectable style={{color: color.noticeInk, fontSize: 13}}>{state.error}</Text>
          {state.status === 'offline' && <Button label="Reconnect" onPress={() => {void conversation.connect()}} />}
          {!!state.pending && !state.sending && <Button label="Retry delivery" onPress={() => {void conversation.send()}} />}
        </View>}
      </View>} />
    </Layouts.Provider>
    {audioState && <View onLayout={event => setAudioHeight(event.nativeEvent.layout.height)}
      style={{marginBottom: agent?.conversation ? composerHeight : 0, width: '100%', maxWidth: metrics.contentWidth, alignSelf: 'center'}}>
      <AudioPanel state={audioState} mute={muted => audio.current?.mute(muted)} close={() => {void audio.current?.close()}} />
    </View>}
    {(!atBottom || conversation.hasNewer) && <View style={{position: 'absolute', bottom: composerHeight + (audioState ? audioHeight : 0) + 7, alignSelf: 'center', backgroundColor: color.surface, borderRadius: 22}}>
      <Button label="Latest messages" icon="arrow-down" disabled={!!state.loadingHistory} onPress={() => {void latest()}} />
    </View>}
    {agent?.conversation && <Composer conversation={conversation} state={state} environment={environment} onHeight={setComposerHeight} />}
  </KeyboardAvoidingView>
}
