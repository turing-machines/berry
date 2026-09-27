import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useTheme, type ThemeMode } from '../theme.tsx'
import type { Conversation } from '../conversation.ts'
import type { Environment } from '../platform/environment.ts'
import { Composer } from './composer.tsx'
import { Message } from './message.tsx'
import { Button } from './button.tsx'
import { AttachmentViewer, type MediaPart } from './attachments.tsx'
import type { Api } from '../api.ts'
import { BrowserPane } from './browser.tsx'
import { Splitter } from '../platform/splitter'

type Panel = { type: 'activity' } | { type: 'browser' } | { type: 'attachment'; parts: readonly MediaPart[]; index: number; dock: boolean }

export function Workspace({ conversation, api, environment, disconnect }: { conversation: Conversation; api: Api; environment: Environment; disconnect(): void }) {
  const state = useSyncExternalStore(conversation.subscribe, conversation.snapshot)
  const { color, mode, setMode, error: themeError } = useTheme()
  const { width } = useWindowDimensions()
  const [place, setPlace] = useState<'chat' | 'agents' | 'settings'>('chat')
  const [panel, setPanel] = useState<Panel>()
  const [composerHeight, setComposerHeight] = useState(85)
  const [dockWidth, setDockWidth] = useState<number>()
  const [resizing, setResizing] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const dockMaximum = Math.max(280, width - 68 - 8 - 320)
  const dockSize = Math.max(280, Math.min(dockMaximum, dockWidth ?? (panel?.type === 'browser' ? width * 0.55 : 420)))
  useEffect(() => {
    let active = true
    void environment.storage.read('dock-width').then(value => {
      if (active && value !== null && Number.isFinite(Number(value)) && Number(value) >= 280) setDockWidth(Number(value))
    }).catch(() => {})
    return () => { active = false }
  }, [environment])
  useEffect(() => {
    if (dockWidth === undefined || resizing) return
    const timer = setTimeout(() => { void environment.storage.write('dock-width', String(dockWidth)).catch(() => {}) }, 250)
    return () => clearTimeout(timer)
  }, [dockWidth, resizing, environment])
  useEffect(() => { setPanel(undefined); setConfirmReset(false) }, [state.generation])
  const agent = state.agents?.find(agent => agent.id === state.agentId)
  const opened = (state.instances ?? []).flatMap(instance => {
    const entry = state.agents?.find(item => item.id === instance.target)
    return entry ? [{ ...entry, ...instance }] : []
  })
  useEffect(() => {
    setPanel(undefined)
    following.current = true
    setAtBottom(true)
  }, [state.instanceId, agent?.conversation])
  const scroll = useRef<ScrollView>(null)
  const following = useRef(true)
  const [atBottom, setAtBottom] = useState(true)
  const outcome = state.execution?.outcome
  const working = !outcome && !!state.execution?.calls.some(call => !call.outcome)
  const failure = outcome && outcome.status !== 'completed' && outcome.status !== 'cancelled'
  const responseStatus = outcome ? { completed: 'Response completed', cancelled: 'Response stopped', failed: 'Response failed', deadline: 'Time limit reached', unknown: 'Response interrupted' }[outcome.status] : undefined
  const isDock = panel && (panel.type !== 'attachment' || panel.dock) && width >= 900
  const browserAvailable = state.resources?.includes('browser') ?? false
  const browserCall = state.execution?.calls.findLast(call => call.target?.definition.name.startsWith('browser_'))?.id
  const observedCall = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (browserAvailable && browserCall && browserCall !== observedCall.current) {
      observedCall.current = browserCall
      setPanel({ type: 'browser' })
    }
  }, [browserAvailable, browserCall])
  useEffect(() => {
    if (!browserAvailable) return
    const controller = new AbortController()
    void api.resource('browser', controller.signal).then(value => {
      if (!controller.signal.aborted && (value as { tabs?: unknown[] }).tabs?.length) setPanel({ type: 'browser' })
    }).catch(() => {})
    return () => controller.abort()
  }, [api, browserAvailable])
  const onOpen = (parts: readonly MediaPart[], index: number) => setPanel({ type: 'attachment', parts, index, dock: false })
  const activity = <View style={{ flex: 1, backgroundColor: color.surface }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 12 }}><Text style={{ color: color.ink, fontWeight: '600' }}>Activity</Text><Button label="Close activity" icon="close" compact onPress={() => setPanel(undefined)} /></View>
    <ScrollView contentContainerStyle={{ padding: 18, gap: 18 }}>
      {outcome && <View style={{ gap: 6 }}>
        <Text style={{ color: failure ? color.danger : color.muted, fontSize: 13 }}>{responseStatus}</Text>
        {(failure || outcome.status === 'completed') && <Text selectable style={{ color: color.secondary, fontSize: 12 }}>{typeof outcome.content === 'string' ? outcome.content : JSON.stringify(outcome.content)}</Text>}
      </View>}
      {(state.execution?.calls ?? []).map(call => <View key={call.id} style={{ gap: 4 }}><Text style={{ color: color.ink, fontSize: 13 }}>{call.target?.definition.name ?? 'Call'}</Text>
        <Text style={{ color: call.outcome?.status === 'failed' ? color.danger : color.muted, fontSize: 12 }}>{call.outcome?.status ?? 'Running'}</Text></View>)}
      {!outcome && !state.execution?.calls.length && <Text style={{ color: color.muted }}>No activity yet.</Text>}
    </ScrollView>
  </View>
  const viewer = panel?.type === 'attachment' ? <AttachmentViewer {...panel} dock={!!isDock} environment={environment} close={() => setPanel(undefined)}
    onIndex={index => setPanel({ ...panel, index })} onDock={() => setPanel({ ...panel, dock: !panel.dock })} /> : undefined
  return <View style={{ flex: 1, flexDirection: 'row', backgroundColor: color.ground }}>
    <View style={{ width: 68, backgroundColor: color.panel, borderRightWidth: 1, borderColor: color.border, alignItems: 'center', paddingVertical: 10 }}>
      <ScrollView style={{ flex: 1, width: '100%' }} contentContainerStyle={{ alignItems: 'center', gap: 8, paddingBottom: 16 }}>
        {opened.map(item => {
          const peers = opened.filter(other => other.name === item.name)
          const label = peers.length > 1 ? `${item.name} ${peers.findIndex(other => other.id === item.id) + 1}` : item.name
          const selected = place === 'chat' && item.id === state.instanceId
          const disabled = !!state.resetting
          return <Pressable key={item.id} accessibilityRole="button" accessibilityLabel={`Switch to ${label}`}
            accessibilityHint={item.reason ?? item.description} accessibilityState={{ selected, disabled }} disabled={disabled}
            aria-current={selected ? 'page' : undefined}
            onPress={() => {
              if (item.id === state.instanceId) setPlace('chat')
              else void conversation.selectInstance(item.id).then(() => { if (conversation.snapshot().status === 'connected') setPlace('chat') })
            }}
            style={({ pressed }) => ({ width: 58, minHeight: 58, paddingVertical: 9, paddingHorizontal: 3, borderRadius: 12, alignItems: 'center', justifyContent: 'center', gap: 5,
              backgroundColor: selected ? color.accentSoft : 'transparent', opacity: disabled ? 0.4 : pressed ? 0.65 : 1 })}>
            <Ionicons name="sparkles-outline" size={21} color={selected ? color.accent : color.secondary} />
            <Text numberOfLines={2} style={{ maxWidth: '100%', fontSize: 10, fontWeight: '600', textAlign: 'center', color: selected ? color.accent : color.muted }}>{label}</Text>
          </Pressable>
        })}
      </ScrollView>
      <View style={{ gap: 12, paddingTop: 8 }}>
        <View style={{ alignItems: 'center' }}><Button label="Agents" icon="grid-outline" compact selected={place === 'agents'} onPress={() => { setPlace('agents'); void conversation.refreshAgents() }} /><Text style={{ fontSize: 10, fontWeight: '600', color: place === 'agents' ? color.accent : color.muted }}>Agents</Text></View>
        <View style={{ alignItems: 'center' }}><Button label="Settings" icon="settings-outline" compact selected={place === 'settings'} onPress={() => setPlace('settings')} /><Text style={{ fontSize: 10, fontWeight: '600', color: place === 'settings' ? color.accent : color.muted }}>Settings</Text></View>
      </View>
    </View>
    {place === 'agents' ? <ScrollView style={{ flex: 1 }} contentContainerStyle={{ width: '100%', maxWidth: 760, alignSelf: 'center', padding: 28, gap: 18 }}>
      <Text style={{ color: color.ink, fontSize: 24, fontWeight: '600' }}>Agents</Text>
      <Text style={{ color: color.secondary, lineHeight: 21 }}>Open an agent. Switch between open agents in the sidebar.</Text>
      {(state.agents ?? []).map(item => <View key={item.id} style={{ padding: 20, gap: 10, borderRadius: 16, borderWidth: 1, borderColor: item.id === state.agentId ? color.accent : color.border, backgroundColor: color.surface }}>
        <Text style={{ color: color.ink, fontSize: 17, fontWeight: '600' }}>{item.name}</Text>
        <Text style={{ color: color.secondary, lineHeight: 21 }}>{item.description}</Text>
        {!item.available && <Text style={{ color: color.danger, lineHeight: 21 }}>Unavailable: {item.reason}</Text>}
        {item.conversation ? <View style={{ flexDirection: 'row', gap: 8 }}><Button label={`Open ${item.name}`} icon="chatbubble-ellipses-outline" disabled={!item.available || state.status !== 'connected' || !!state.resetting || !!state.launching}
          onPress={() => { void conversation.select(item.id).then(() => { if (conversation.snapshot().status === 'connected') setPlace('chat') }) }} />
          {item.id !== state.entry && <Button label={`New instance of ${item.name}`} icon="add-outline" disabled={!item.available || state.status !== 'connected' || !!state.resetting || !!state.launching}
            onPress={() => { void conversation.launch(item.id).then(() => { if (conversation.snapshot().status === 'connected' && !conversation.snapshot().error) setPlace('chat') }) }} />}
          </View>
          : <Text style={{ color: color.muted, fontSize: 12 }}>No conversation interface</Text>}
      </View>)}
      {!!state.error && <Text accessibilityRole="alert" style={{ color: color.danger }}>{state.error}</Text>}
    </ScrollView> : place === 'settings' ? <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 28, gap: 24 }}>
      <Text style={{ color: color.ink, fontSize: 24, fontWeight: '600' }}>Settings</Text>
      <View style={{ gap: 12 }}><Text style={{ color: color.secondary, fontSize: 13 }}>Appearance</Text>
        <View style={{ flexDirection: 'row', gap: 8 }}>{(['system', 'light', 'dark'] as ThemeMode[]).map(value => <Button key={value} label={value[0]!.toUpperCase() + value.slice(1)} selected={mode === value} onPress={() => setMode(value)} />)}</View>
        {!!themeError && <Text style={{ color: color.danger }}>{themeError}</Text>}
      </View>
      <View style={{ gap: 8 }}><Text style={{ color: color.secondary, fontSize: 13 }}>Machine</Text><Text selectable style={{ color: color.muted, fontSize: 12 }}>{state.machineId ?? 'Not connected'}</Text></View>
      <View style={{ alignItems: 'flex-start' }}><Button label="Disconnect" icon="log-out-outline" disabled={!!state.resetting} onPress={disconnect} /></View>
      {state.resettable && <View style={{ gap: 10, maxWidth: 560, borderTopWidth: 1, borderColor: color.border, paddingTop: 24 }}>
        <Text style={{ color: color.danger, fontSize: 16, fontWeight: '600' }}>Reset machine</Text>
        <Text style={{ color: color.secondary, lineHeight: 21 }}>Stop current work, erase this machine's chat, history, attachments and workspace files, and start a fresh assistant. API keys, browser sign-ins and appearance settings are kept.</Text>
        {confirmReset && <Text style={{ color: color.danger }}>This cannot be undone. Files outside the machine workspace are not affected.</Text>}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {confirmReset ? <>
            <Button label={state.resetting ? 'Resetting machine…' : 'Erase and restart'} disabled={!!state.resetting} onPress={() => { setPanel(undefined); void conversation.reset().then(() => { setConfirmReset(false); if (conversation.snapshot().status === 'connected') setPlace('chat') }) }} />
            <Button label="Cancel reset" disabled={!!state.resetting} onPress={() => setConfirmReset(false)} />
          </> : <Button label="Reset machine" icon="trash-outline" disabled={state.status !== 'connected'} onPress={() => setConfirmReset(true)} />}
        </View>
        {!!state.error && <Text accessibilityRole="alert" style={{ color: color.danger }}>{state.error}</Text>}
        {state.status === 'offline' && !!state.error && <Button label="Reconnect" onPress={() => { void conversation.connect() }} />}
      </View>}
    </ScrollView> : <KeyboardAvoidingView style={{ flex: 1, minWidth: 0 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <ScrollView ref={scroll} style={{ flex: 1 }} contentContainerStyle={{ width: '100%', maxWidth: 760, alignSelf: 'center', paddingHorizontal: 18, paddingTop: 80, paddingBottom: composerHeight + 64, gap: 10 }}
        onContentSizeChange={() => { if (following.current) scroll.current?.scrollToEnd({ animated: false }) }} scrollEventThrottle={100}
        onScroll={event => { const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent; following.current = contentSize.height - contentOffset.y - layoutMeasurement.height < 70; setAtBottom(following.current) }}>
        {!state.messages.length && <Text style={{ color: color.muted, fontSize: 13, textAlign: 'center', paddingTop: 36 }}>{agent?.conversation ? 'Send a message or bring a file to work on.' : 'No conversation interface. View the result in Activity.'}</Text>}
        {state.messages.map(message => <Message key={message.id} value={message.content} mine={message.role === 'user'} onOpen={onOpen} />)}
        {state.pending && !state.messages.some(message => message.id === state.pending!.id) && <View style={{ gap: 5, alignItems: 'flex-end' }}>
          <Message value={state.pending.content} mine provisional onOpen={onOpen} /><Text style={{ color: color.muted, fontSize: 11 }}>{state.sending ? 'Sending…' : 'Delivery unconfirmed'}</Text>
        </View>}
        {!!state.preview && <Message value={state.preview} mine={false} provisional onOpen={onOpen} />}
        {state.status === 'offline' && !state.error && <Text style={{ color: color.muted, fontSize: 12 }}>Connection interrupted. Reconnecting automatically…</Text>}
        {working && !state.preview && <View style={{ alignSelf: 'flex-start', padding: 15, borderRadius: 18, backgroundColor: color.bubbleIn }}><ActivityIndicator accessibilityLabel="Working" size="small" color={color.accent} /></View>}
        {!!state.error && <View accessibilityRole="alert" style={{ backgroundColor: color.notice, borderRadius: 16, padding: 14, gap: 8 }}>
          <Text selectable style={{ color: color.noticeInk, fontSize: 13 }}>{state.error}</Text>
          {state.status === 'offline' && <Button label="Reconnect" onPress={() => { void conversation.connect() }} />}
          {!!state.pending && !state.sending && <Button label="Retry delivery" onPress={() => { void conversation.send() }} />}
        </View>}
      </ScrollView>
      <View style={{ position: 'absolute', left: 0, right: 0, top: 0, minHeight: 64, paddingHorizontal: 18, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: color.ground }}>
        <View><Text style={{ fontSize: 17, fontWeight: '600', color: color.ink }}>{agent?.name ?? 'Berry'}</Text><Text style={{ fontSize: 10, color: failure ? color.danger : color.muted }}>{state.status === 'connected' || state.status === 'connecting' && state.execution ? working ? 'Working' : failure ? responseStatus : 'Conversation' : state.status === 'offline' && !state.error ? 'Reconnecting…' : state.status}</Text></View>
        <View style={{ flexDirection: 'row', gap: 4 }}>
          {browserAvailable && <Button label="Browser" icon="globe-outline" compact selected={panel?.type === 'browser'} onPress={() => setPanel(panel?.type === 'browser' ? undefined : { type: 'browser' })} />}
          <Button label="Activity" icon="pulse-outline" compact selected={panel?.type === 'activity'} onPress={() => setPanel(panel?.type === 'activity' ? undefined : { type: 'activity' })} />
        </View>
      </View>
      {!atBottom && <View style={{ position: 'absolute', bottom: composerHeight + 7, alignSelf: 'center', backgroundColor: color.surface, borderRadius: 22 }}><Button label="Latest messages" icon="arrow-down" compact onPress={() => { following.current = true; setAtBottom(true); scroll.current?.scrollToEnd({ animated: true }) }} /></View>}
      {agent?.conversation && <Composer conversation={conversation} state={state} environment={environment} onHeight={setComposerHeight} />}
    </KeyboardAvoidingView>}
    {isDock && place === 'chat' && <>
      <Splitter value={dockSize} min={280} max={dockMaximum} onChange={setDockWidth} onDrag={setResizing} />
      <View nativeID="workspace-dock" style={{ width: dockSize, borderLeftWidth: 1, borderColor: color.border }}>
        {panel?.type === 'browser' ? <BrowserPane api={api} resizing={resizing} close={() => setPanel(undefined)} /> : panel?.type === 'activity' ? activity : viewer}
      </View>
    </>}
    {panel?.type === 'browser' && !isDock && place === 'chat' && <View style={{ position: 'absolute', inset: 0 }}><BrowserPane api={api} close={() => setPanel(undefined)} /></View>}
    {panel?.type === 'attachment' && !isDock && viewer}
    {panel?.type === 'activity' && !isDock && <View style={{ position: 'absolute', inset: 0 }}>{activity}</View>}
  </View>
}
