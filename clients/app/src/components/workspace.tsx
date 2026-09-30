import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View, useWindowDimensions } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useTheme, type ThemeMode } from '../theme.tsx'
import { selectedAgent, type Conversation } from '../conversation.ts'
import type { Environment } from '../platform/environment.ts'
import { Composer } from './composer.tsx'
import { Message } from './message.tsx'
import { Button } from './button.tsx'
import { AttachmentViewer, type MediaPart } from './attachments.tsx'
import type { Api } from '../api.ts'
import { BrowserPane } from './browser.tsx'
import { Splitter } from '../platform/splitter'
import { useResource } from '../resource.ts'
import { ServicePane, type ServiceView } from './service.tsx'
import { Activity } from './activity.tsx'
import { Views } from '../views.ts'
import { useAutoScroll } from '../scroll.ts'
import { Surface, type SurfaceView, type InterfaceOffer } from './surface.tsx'
import type { SurfaceReference } from '../../../../machine/ui/content.ts'

type Panel = { type: 'activity' } | { type: 'browser' } | { type: 'attachment'; parts: readonly MediaPart[]; index: number; dock: boolean }

export function Workspace({ conversation, api, environment, disconnect }: { conversation: Conversation; api: Api; environment: Environment; disconnect(): void }) {
  const state = useSyncExternalStore(conversation.subscribe, conversation.snapshot)
  const { color, mode, setMode, error: themeError } = useTheme()
  const { width } = useWindowDimensions()
  const [place, setPlace] = useState<'chat' | 'agents' | 'settings' | 'service' | 'resources' | 'surface'>('chat')
  const [surface, setSurface] = useState<SurfaceReference>()
  const surfaces = useResource<{items: SurfaceView[]; offers?: InterfaceOffer[]; pending: {id: string; error: string}[]}>(api, 'ui', state.resources?.includes('ui') ?? false)
  const [interfaceError, setInterfaceError] = useState('')
  const [openingInterface, setOpeningInterface] = useState(false)
  const [instanceOffers, setInstanceOffers] = useState<InterfaceOffer[]>([])
  useEffect(() => {
    const controller = new AbortController()
    setInstanceOffers([])
    if (state.instanceId && state.resources?.includes('ui')) {
      void api.resource('ui', controller.signal, {operation: 'offers', instanceId: state.instanceId}).then(value => {
        if (!controller.signal.aborted) setInstanceOffers((value as {items: InterfaceOffer[]}).items)
      }).catch(error => { if (!controller.signal.aborted) setInterfaceError(error instanceof Error ? error.message : 'Instance interfaces unavailable') })
    }
    return () => controller.abort()
  }, [api, state.instanceId, state.generation, state.resources])
  const openInterface = async (offer: InterfaceOffer) => {
    setInterfaceError(''); setOpeningInterface(true)
    try {
      // A reusable installed interface is a presentation scope, not a singleton
      // agent. Retrying/reopening this launcher action recovers the same surface.
      const source = await api.resource('ui', new AbortController().signal, {operation: 'launch', root: offer.root, name: offer.name, requestId: 'launcher',
        ...(offer.instanceId ? {instanceId: offer.instanceId} : {})}) as SurfaceReference
      setSurface(source); setPlace('surface')
    } catch (error) { setInterfaceError(error instanceof Error ? error.message : 'Could not open interface') }
    finally {setOpeningInterface(false)}
  }
  const offerButton = (offer: InterfaceOffer) => offer.scope === 'instance' && !offer.instanceId
    ? <Text key={`${offer.root}/${offer.name}`} style={{color: color.muted}}>Open an agent instance to use {offer.title}.</Text>
    : <Button key={`${offer.root}/${offer.name}`} label={`Open graphical interface: ${offer.title}`} icon="globe-outline"
      disabled={!offer.available || openingInterface || state.status !== 'connected' || !!state.resetting} onPress={() => {void openInterface(offer)}} />
  const [instanceSearch, setInstanceSearch] = useState('')
  const views = useMemo(() => new Views(environment.storage, `${api.url}/${state.machineId}/${state.generation}/closed-views`), [api, environment, state.machineId, state.generation])
  const viewState = useSyncExternalStore(views.subscribe, views.snapshot)
  useEffect(() => { void views.load() }, [views])
  const showService = (id: string) => { void views.open(id); setServiceId(id); setPlace('service') }
  const showInstance = async (operation: Promise<void>) => {
    await operation
    const next = conversation.snapshot()
    if (next.status !== 'connected' || next.error) return
    if (next.instanceId) await views.open(next.instanceId)
    setPlace('chat')
  }
  const [serviceId, setServiceId] = useState<string>()
  const services = useResource<{items: ServiceView[]}>(api, 'services', state.resources?.includes('services') ?? false)
  const schedules = useResource<{items: {id: string; configuration: {name: string}; status: string; runs: number; reason?: string}[]; error?: string}>(api, 'schedules', state.resources?.includes('schedules') ?? false)
  const [scheduleError, setScheduleError] = useState('')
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
  useEffect(() => { setPanel(undefined); setConfirmReset(false); setServiceId(undefined); setPlace('chat') }, [state.generation])
  const agent = selectedAgent(state)
  const attachedInstance = state.instances?.find(item => item.id === surfaces.value?.items.find(item => item.surface === surface?.surface)?.instanceId)
  useEffect(() => {
    if (viewState.ready && place === 'chat' && state.instanceId && viewState.closed.includes(state.instanceId)) setPlace('resources')
  }, [viewState, place, state.instanceId])
  const opened = viewState.ready ? (state.instances ?? []).filter(instance => !viewState.closed.includes(instance.id)
    && instance.status !== 'terminated') : []
  useEffect(() => {
    setPanel(undefined)
  }, [state.instanceId, agent?.conversation])
  const {scroll, atBottom, scrollToEnd} = useAutoScroll(`${state.instanceId}/${place}`)
  const outcome = state.execution?.outcome
  const working = state.execution?.status === 'running'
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
  const activity = <Activity key={state.executionId} api={api} executionId={state.executionId} close={() => setPanel(undefined)} />
  const viewer = panel?.type === 'attachment' ? <AttachmentViewer {...panel} dock={!!isDock} environment={environment} close={() => setPanel(undefined)}
    onIndex={index => setPanel({ ...panel, index })} onDock={() => setPanel({ ...panel, dock: !panel.dock })} /> : undefined
  return <View style={{ flex: 1, flexDirection: 'row', backgroundColor: color.ground }}>
    <View style={{ width: 68, backgroundColor: color.panel, borderRightWidth: 1, borderColor: color.border, alignItems: 'center', paddingVertical: 10 }}>
      <ScrollView style={{ flex: 1, width: '100%' }} contentContainerStyle={{ alignItems: 'center', gap: 8, paddingBottom: 16 }}>
        {opened.map(item => {
          const title = item.title ?? item.name
          const peers = (state.instances ?? []).filter(other => (other.title ?? other.name) === title)
          const label = peers.length > 1 ? `${title} ${peers.findIndex(other => other.id === item.id) + 1}` : title
          const selected = place === 'chat' && item.id === state.instanceId
          const disabled = !!state.resetting
          return <Pressable key={item.id} accessibilityRole="button" accessibilityLabel={`Switch to ${label}`}
            accessibilityHint={item.reason ?? (item.preview || item.description)} accessibilityState={{ selected, disabled }} disabled={disabled}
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
        {(viewState.ready ? services.value?.items ?? [] : []).filter(item => !viewState.closed.includes(item.id)
          && !['stopped', 'completed', 'failed'].includes(item.status)).map(item => <Pressable key={item.id}
          accessibilityRole="button" accessibilityLabel={`Switch to ${item.name}`} accessibilityState={{selected: place === 'service' && serviceId === item.id}}
          onPress={() => { setServiceId(item.id); setPlace('service') }}
          style={{width: 58, minHeight: 58, padding: 6, borderRadius: 12, alignItems: 'center', justifyContent: 'center', gap: 5,
            backgroundColor: place === 'service' && serviceId === item.id ? color.accentSoft : 'transparent'}}>
          <Ionicons name={item.driver === 'http' ? 'globe-outline' : 'terminal-outline'} size={21} color={color.secondary} />
          <Text numberOfLines={2} style={{fontSize: 10, textAlign: 'center', color: color.muted}}>{item.name}</Text>
        </Pressable>)}
      </ScrollView>
      <View style={{ gap: 12, paddingTop: 8 }}>
        <View style={{ alignItems: 'center' }}><Button label="Resources" icon="layers-outline" compact selected={place === 'resources'} onPress={() => { setPlace('resources'); void conversation.refreshAgents() }} /><Text style={{ fontSize: 10, fontWeight: '600', color: place === 'resources' ? color.accent : color.muted }}>Resources</Text></View>
        <View style={{ alignItems: 'center' }}><Button label="Agents" icon="grid-outline" compact selected={place === 'agents'} onPress={() => { setPlace('agents'); void conversation.refreshAgents() }} /><Text style={{ fontSize: 10, fontWeight: '600', color: place === 'agents' ? color.accent : color.muted }}>Agents</Text></View>
        <View style={{ alignItems: 'center' }}><Button label="Settings" icon="settings-outline" compact selected={place === 'settings'} onPress={() => setPlace('settings')} /><Text style={{ fontSize: 10, fontWeight: '600', color: place === 'settings' ? color.accent : color.muted }}>Settings</Text></View>
      </View>
    </View>
    {place === 'resources' ? <ScrollView style={{flex: 1}} contentContainerStyle={{width: '100%', maxWidth: 760, alignSelf: 'center', padding: 28, gap: 18}}>
      <Text style={{color: color.ink, fontSize: 24, fontWeight: '600'}}>Resources</Text>
      <Text style={{color: color.secondary, lineHeight: 21}}>Inspect work and reopen its views. Closing a view keeps its work running.</Text>
      {!!surfaces.value?.items.length && <Text style={{color: color.ink, fontSize: 18}}>Interfaces</Text>}
      {(surfaces.value?.items ?? []).map(item => <View key={item.surface} style={{padding: 20, gap: 10, borderRadius: 16, borderWidth: 1, borderColor: color.border}}>
        <Text style={{color: color.ink, fontWeight: '600'}}>{item.title}</Text>
        <Text style={{color: color.secondary}}>{item.fallback}</Text>
        <Button label={`View interface: ${item.title}`} disabled={!item.active} onPress={() => {setSurface({surface: item.surface, revision: item.revision}); setPlace('surface')}} />
      </View>)}
      {(surfaces.value?.pending ?? []).map(item => <Text key={item.id} selectable style={{color: color.danger}}>UI action unresolved: {item.error}</Text>)}
      {!!state.instances?.length && <Text style={{color: color.ink, fontSize: 18}}>Agent instances</Text>}
      {!!state.instances?.length && <TextInput accessibilityLabel="Find saved work" placeholder="Find saved work" placeholderTextColor={color.muted}
        value={instanceSearch} onChangeText={setInstanceSearch} style={{color: color.ink, padding: 12, borderWidth: 1, borderColor: color.border, borderRadius: 10}} />}
      {[...(state.instances ?? [])].filter(item => [item.title, item.name, item.preview, item.id].some(value => value?.toLocaleLowerCase().includes(instanceSearch.trim().toLocaleLowerCase())))
        .sort((a, b) => b.revision - a.revision).map(item => <View key={item.id} testID={`instance-${item.id}`} style={{padding: 20, gap: 10, borderRadius: 16, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>
        <Text style={{color: color.ink, fontWeight: '600'}}>{item.title ?? item.name}</Text>
        {!!item.preview && <Text style={{color: color.ink}}>{item.preview}</Text>}
        <Text style={{color: color.muted}}>{item.status}</Text>
        <Text style={{color: color.muted, fontSize: 12}}>Last activity: {new Date(item.updatedAt).toLocaleString()}</Text>
        {!!item.reason && <Text style={{color: color.secondary}}>{item.reason}</Text>}
        <Text selectable style={{color: color.muted, fontSize: 12}}>{item.id}</Text>
        <Button label={`Open instance of ${item.title ?? item.name}`} icon="open-outline" onPress={() => { void showInstance(conversation.selectInstance(item.id)) }} />
      </View>)}
      {!!services.value?.items.length && <Text style={{color: color.ink, fontSize: 18}}>Sites and services</Text>}
      {(services.value?.items ?? []).map(item => <View key={item.id} style={{padding: 20, gap: 10, borderRadius: 16, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>
        <Text style={{color: color.ink, fontWeight: '600'}}>{item.name}</Text><Text style={{color: color.muted}}>{item.status}</Text>
        <Button label={`Open ${item.name}`} icon="open-outline" onPress={() => showService(item.id)} />
      </View>)}
      {!!schedules.value?.items.length && <Text style={{color: color.ink, fontSize: 18}}>Background schedules</Text>}
      {(schedules.value?.items ?? []).map(item => <View key={item.id} style={{padding: 20, gap: 10, borderRadius: 16, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>
        <Text style={{color: color.ink, fontWeight: '600'}}>{item.configuration.name}</Text>
        <Text style={{color: color.muted}}>{item.status} · {item.runs} runs</Text>
        {!!item.reason && <Text style={{color: color.danger}}>{item.reason}</Text>}
        <Button label={`Pause ${item.configuration.name}`} icon="pause-outline" disabled={!schedules.connected || item.status !== 'active'} onPress={() => {
          setScheduleError('')
          void api.resource('schedules', new AbortController().signal, {id: item.id}).catch(error => setScheduleError(error instanceof Error ? error.message : 'Pause failed'))
        }} />
      </View>)}
      {!!(scheduleError || schedules.value?.error) && <Text style={{color: color.danger}}>{scheduleError || schedules.value?.error}</Text>}
      {!!viewState.error && <Text style={{color: color.danger}}>{viewState.error}</Text>}
    </ScrollView> : place === 'agents' ? <ScrollView style={{ flex: 1 }} contentContainerStyle={{ width: '100%', maxWidth: 760, alignSelf: 'center', padding: 28, gap: 18 }}>
      <Text style={{ color: color.ink, fontSize: 24, fontWeight: '600' }}>Agents</Text>
      <Text style={{ color: color.secondary, lineHeight: 21 }}>Open an installed agent. Switch between open instances in the sidebar.</Text>
      {(state.agents ?? []).map(item => {
        const label = item.title ?? item.name
        const peers = state.agents!.filter(other => (other.title ?? other.name) === label)
        return <View key={item.id} style={{ padding: 20, gap: 10, borderRadius: 16, borderWidth: 1, borderColor: item.id === state.agentId ? color.accent : color.border, backgroundColor: color.surface }}>
        <Text style={{ color: color.ink, fontSize: 17, fontWeight: '600' }}>{label}</Text>
        <Text style={{ color: color.secondary, lineHeight: 21 }}>{item.description}</Text>
        {peers.length > 1 && <Text selectable style={{ color: color.muted, fontSize: 12 }}>Installation · {item.selection?.id ?? item.name}</Text>}
        {!item.available && <Text style={{ color: color.danger, lineHeight: 21 }}>Unavailable: {item.reason}</Text>}
        {item.conversation ? <View style={{ flexDirection: 'row', gap: 8 }}><Button label={`Open ${label}`} icon="chatbubble-ellipses-outline" disabled={!item.available || state.status !== 'connected' || !!state.resetting || !!state.launching}
          onPress={() => { void showInstance(conversation.select(item.id)) }} />
          {item.id !== state.entry && <Button label={`New instance of ${label}`} icon="add-outline" disabled={!item.available || state.status !== 'connected' || !!state.resetting || !!state.launching}
            onPress={() => { void showInstance(conversation.launch(item.id)) }} />}
          </View>
          : <Text style={{ color: color.muted, fontSize: 12 }}>No conversation interface</Text>}
        {(surfaces.value?.offers ?? []).filter(offer => offer.target === item.target && (!item.selection || offer.selection?.id === item.selection.id)).map(offerButton)}
        {item.selection && <Button label={`Remove ${label}`} icon="remove-circle-outline" disabled={state.status !== 'connected' || !!state.resetting}
          onPress={() => { void conversation.removeAgent(item.id) }} />}
      </View>})}
      {(surfaces.value?.offers ?? []).filter(offer => !state.agents?.some(agent => agent.target === offer.target && (!agent.selection || agent.selection.id === offer.selection?.id))).map(offer =>
        <View key={`${offer.selection?.id}/${offer.root}/${offer.name}`} style={{padding: 20, gap: 10, borderRadius: 16, borderWidth: 1, borderColor: color.border, backgroundColor: color.surface}}>
          <Text style={{color: color.ink, fontWeight: '600'}}>{offer.title}</Text>
          <Text style={{color: color.secondary}}>{offer.fallback}</Text>
          {!!offer.reason && <Text style={{color: color.danger}}>{offer.reason}</Text>}
          {offerButton(offer)}
        </View>)}
      {!!interfaceError && <Text accessibilityRole="alert" style={{color: color.danger}}>{interfaceError}</Text>}
      {!!state.error && <Text accessibilityRole="alert" style={{ color: color.danger }}>{state.error}</Text>}
    </ScrollView> : place === 'surface' && surface ? <ScrollView style={{flex: 1}} contentContainerStyle={{padding: 24, gap: 12}}>
      <Button label="Back to Resources" onPress={() => setPlace('resources')} />
      <Surface key={`${surface.surface}/${surface.revision}`} api={api} source={surface} identity={environment.identity}
        {...(attachedInstance ? {onInstance: () => {void showInstance(conversation.selectInstance(attachedInstance.id))}} : {})} />
    </ScrollView> : place === 'service' ? <ServicePane key={serviceId} service={services.value?.items.find(item => item.id === serviceId)} api={api} connected={services.connected}
      close={() => { if (serviceId) void views.close(serviceId); setPlace('resources') }} /> : place === 'settings' ? <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 28, gap: 24 }}>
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
      <ScrollView {...scroll} accessibilityLabel="Conversation history" style={{ flex: 1 }} contentContainerStyle={{ width: '100%', maxWidth: 760, alignSelf: 'center', paddingHorizontal: 18, paddingTop: 80, paddingBottom: composerHeight + 64, gap: 10 }}>
        {instanceOffers.map(offerButton)}
        {!!interfaceError && <Text accessibilityRole="alert" style={{color: color.danger}}>{interfaceError}</Text>}
        {!state.messages.length && <Text style={{ color: color.muted, fontSize: 13, textAlign: 'center', paddingTop: 36 }}>{agent?.conversation ? 'Send a message or bring a file to work on.' : 'No conversation interface. View the result in Activity.'}</Text>}
        {state.messages.map(message => <Message key={message.id} value={message.content} mine={message.role === 'user'} onOpen={onOpen} api={api} source={message.source}
          renderSurface={(source, index) => <Surface key={`${state.machineId}/${state.generation}/${message.id}/${index}/${source.surface}/${source.revision}`} api={api} source={source} identity={environment.identity} conversation
            autoOpen={() => conversation.claimPresentation(message.id, index)} />} />)}
        {state.pending && !state.messages.some(message => message.id === state.pending!.id) && <View style={{ gap: 5, alignItems: 'flex-end' }}>
          <Message value={state.pending.content} mine provisional onOpen={onOpen} /><Text style={{ color: color.muted, fontSize: 11 }}>{state.sending ? 'Sending…' : 'Delivery unconfirmed'}</Text>
        </View>}
        {!!state.preview && <Message value={state.preview} mine={false} provisional onOpen={onOpen} api={api} source={state.previewSource} renderSurface={()=>null} />}
        {state.status === 'offline' && !state.error && <Text style={{ color: color.muted, fontSize: 12 }}>Connection interrupted. Reconnecting automatically…</Text>}
        {working && !state.preview && <View style={{ alignSelf: 'flex-start', padding: 15, borderRadius: 18, backgroundColor: color.bubbleIn }}><ActivityIndicator accessibilityLabel="Working" size="small" color={color.accent} /></View>}
        {!!state.error && <View accessibilityRole="alert" style={{ backgroundColor: color.notice, borderRadius: 16, padding: 14, gap: 8 }}>
          <Text selectable style={{ color: color.noticeInk, fontSize: 13 }}>{state.error}</Text>
          {state.status === 'offline' && <Button label="Reconnect" onPress={() => { void conversation.connect() }} />}
          {!!state.pending && !state.sending && <Button label="Retry delivery" onPress={() => { void conversation.send() }} />}
        </View>}
      </ScrollView>
      <View style={{ position: 'absolute', left: 0, right: 0, top: 0, minHeight: 64, paddingHorizontal: 18, paddingVertical: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: color.ground }}>
        <View><Text style={{ fontSize: 17, fontWeight: '600', color: color.ink }}>{agent?.title ?? agent?.name ?? 'Berry'}</Text><Text style={{ fontSize: 10, color: failure ? color.danger : color.muted }}>{state.status === 'connected' || state.status === 'connecting' && state.execution ? working ? 'Working' : failure ? responseStatus : 'Conversation' : state.status === 'offline' && !state.error ? 'Reconnecting…' : state.status}</Text></View>
        <View style={{ flexDirection: 'row', gap: 4 }}>
          {browserAvailable && <Button label="Browser" icon="globe-outline" compact selected={panel?.type === 'browser'} onPress={() => setPanel(panel?.type === 'browser' ? undefined : { type: 'browser' })} />}
          <Button label="Activity" icon="pulse-outline" compact selected={panel?.type === 'activity'} onPress={() => setPanel(panel?.type === 'activity' ? undefined : { type: 'activity' })} />
          {state.instanceId && <Button label="Close view" icon="close-outline" compact onPress={() => { void views.close(state.instanceId!); setPlace('resources') }} />}
        </View>
      </View>
      {!atBottom && <View style={{ position: 'absolute', bottom: composerHeight + 7, alignSelf: 'center', backgroundColor: color.surface, borderRadius: 22 }}><Button label="Latest messages" icon="arrow-down" compact onPress={scrollToEnd} /></View>}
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
