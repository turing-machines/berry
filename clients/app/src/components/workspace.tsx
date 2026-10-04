import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native'
import { useTheme, type ThemeMode } from '../theme.tsx'
import { selectedAgent, type Conversation } from '../conversation.ts'
import type { Environment } from '../platform/contracts.ts'
import { Composer } from './composer.tsx'
import { Message } from './message.tsx'
import { Progress } from './progress.tsx'
import { Button } from './button.tsx'
import type { Api } from '../../../shared/api.ts'
import { useResource } from '../resource.ts'
import { ServicePane, type ServiceView } from './service.tsx'
import { Views } from '../views.ts'
import { useAutoScroll } from '../scroll.ts'
import { Surface, type SurfaceView, type InterfaceOffer } from './surface.tsx'
import {InstanceView, OfferView} from './instance-view.tsx'
import {WorkArea} from './work-area.tsx'
import {Notifications, useNotifications} from './notifications.tsx'
import type { SurfaceReference } from '../../../../machine/ui/content.ts'
import {ComponentSettings, ComponentViewPane} from './component-settings.tsx'
import {SecretSettings} from './secret-settings.tsx'
import {Agents} from './agents.tsx'
import {Resources, type ScheduleView} from './resources.tsx'
import {Navigation} from './navigation.tsx'
import {Details, displayName} from './collection.tsx'
import type {ComponentSnapshot} from '../../../../machine/components.ts'
import type {InstalledComponentView} from '../../../../machine/ui/components.ts'

export function Workspace({ conversation, api, environment, disconnect, reopen }: { conversation: Conversation; api: Api; environment: Environment; disconnect(): void; reopen?(): Promise<void> }) {
  const state = useSyncExternalStore(conversation.subscribe, conversation.snapshot)
  const dedicated = environment.presentation.dedicated
  const { color, mode, setMode, error: themeError } = useTheme()
  const [place, setPlace] = useState<'instance' | 'agents' | 'settings' | 'service' | 'resources' | 'surface' | 'notifications' | 'component'>('instance')
  const [componentView, setComponentView] = useState<InstalledComponentView>()
  const [settingsTab, setSettingsTab] = useState<'general' | 'components' | 'secrets'>('general')
  const settingsScroll = useRef<ScrollView>(null)
  const components = useResource<ComponentSnapshot>(api, 'components', !dedicated && (state.resources?.includes('components') ?? false))
  const assembly = useResource<{pending: {id: string; reason: string}[]}>(api, 'assembly', !dedicated && (state.resources?.includes('assembly') ?? false))
  const [surface, setSurface] = useState<SurfaceReference>()
  const [offer, setOffer] = useState<InterfaceOffer>()
  const surfaces = useResource<{items: SurfaceView[]; offers?: InterfaceOffer[]; pending: {id: string; error: string}[]}>(api, 'ui', !dedicated && (state.resources?.includes('ui') ?? false))
  const openInterface = (offer: InterfaceOffer) => {
    setSurface(undefined); setOffer(offer); setPlace('surface')
  }
  const offerButton = (offer: InterfaceOffer) => offer.scope === 'instance' && !offer.instanceId
    ? <Text key={`${offer.root}/${offer.name}`} style={{color: color.muted}}>Open an agent instance to use {offer.title}.</Text>
    : <Button key={`${offer.root}/${offer.name}`} label={`Open graphical interface: ${offer.title}`} icon="globe-outline"
      disabled={!offer.available || state.status !== 'connected' || !!state.resetting} onPress={() => {void openInterface(offer)}} />
  const views = useMemo(() => new Views(environment.storage, `${api.url}/${state.machineId}/${state.generation}/${environment.presentation.viewId}/closed-views`), [api, environment, state.machineId, state.generation])
  const viewState = useSyncExternalStore(views.subscribe, views.snapshot)
  useEffect(() => { void views.load() }, [views])
  const showService = (id: string) => { void views.open(id); setServiceId(id); setPlace('service') }
  const showInstance = async (operation: Promise<void>) => {
    await operation
    const next = conversation.snapshot()
    if (next.status !== 'connected' || next.error) return
    if (next.instanceId) await views.open(next.instanceId)
    setPlace('instance')
  }
  const [serviceId, setServiceId] = useState<string>()
  const services = useResource<{items: ServiceView[]}>(api, 'services', state.resources?.includes('services') ?? false)
  const schedules = useResource<{items: ScheduleView[]; error?: string}>(api, 'schedules', !dedicated && (state.resources?.includes('schedules') ?? false))
  const [scheduleError, setScheduleError] = useState('')
  const notifications = useNotifications(api, environment, !dedicated && (state.resources?.includes('notifications') ?? false))
  const [composerHeight, setComposerHeight] = useState(85)
  const [confirmReset, setConfirmReset] = useState(false)
  useEffect(() => { setConfirmReset(false); setServiceId(undefined); setPlace('instance') }, [state.generation])
  const agent = selectedAgent(state)
  useEffect(() => {environment.presentation.title?.(agent?.title ?? agent?.name ?? '')}, [environment, agent?.title, agent?.name])
  const attachedInstance = state.instances?.find(item => item.id === surfaces.value?.items.find(item => item.surface === surface?.surface)?.instanceId)
  useEffect(() => {
    if (!dedicated && viewState.ready && place === 'instance' && state.instanceId && viewState.closed.includes(state.instanceId)) setPlace('resources')
  }, [viewState, place, state.instanceId])
  const opened = viewState.ready ? (state.instances ?? []).filter(instance => !viewState.closed.includes(instance.id)
    && instance.status !== 'terminated') : []
  const {scroll, atBottom, scrollToEnd} = useAutoScroll(`${state.instanceId}/${place}`)
  const working = state.execution?.status === 'running'
  return <View style={{ flex: 1, flexDirection: 'row', backgroundColor: color.ground }}>
    {!dedicated && <Navigation place={place} notifications={state.resources?.includes('notifications') ? notifications.unread : undefined}
      navigate={next => {setPlace(next); if (next === 'agents' || next === 'resources') void conversation.refreshAgents()}}
      work={[
        ...opened.map(item => {
          const title = item.title ?? item.name, peers = (state.instances ?? []).filter(other => (other.title ?? other.name) === title)
          const suffix = peers.length > 1 ? ` ${peers.findIndex(other => other.id === item.id) + 1}` : ''
          return {id: item.id, title: displayName(item) + suffix, label: `Switch to ${title}${suffix}`, icon: 'chatbubble-ellipses-outline' as const,
            selected: place === 'instance' && item.id === state.instanceId, disabled: !!state.resetting,
            open: () => {void showInstance(conversation.selectInstance(item.id))}}
        }),
        ...(viewState.ready ? services.value?.items ?? [] : []).filter(item => !item.instanceId && !viewState.closed.includes(item.id)
          && !['stopped', 'completed', 'failed'].includes(item.status)).map(item => ({id: item.id, title: item.name, label: `Switch to ${item.name}`,
          icon: item.driver === 'http' ? 'globe-outline' as const : 'terminal-outline' as const, selected: place === 'service' && serviceId === item.id,
          disabled: false, open: () => showService(item.id)})),
      ]} />}
    {place === 'component' && componentView ? <ComponentViewPane key={`${componentView.owner}/${componentView.revision}/${componentView.id}`} api={api} view={componentView} close={() => setPlace('resources')} />
      : place === 'notifications' ? <Notifications api={api} feed={notifications} /> : place === 'resources' ? <Resources state={state} environment={environment}
        componentViews={components.value?.activation.views ?? []} surfaces={surfaces.value?.items ?? []} pending={surfaces.value?.pending ?? []}
        services={services.value?.items ?? []} schedules={schedules.value?.items ?? []} schedulesConnected={schedules.connected}
        error={scheduleError || schedules.value?.error || viewState.error || ''}
        openInstance={id => {void showInstance(conversation.selectInstance(id))}} openComponent={view => {setComponentView(view); setPlace('component')}}
        openSurface={view => {setOffer(undefined); setSurface({surface: view.surface, revision: view.revision}); setPlace('surface')}} openService={showService}
        pauseSchedule={id => {setScheduleError(''); void api.resource('schedules', new AbortController().signal, {id}).catch(error => setScheduleError(error instanceof Error ? error.message : 'Pause failed'))}}
        openAgents={() => {setPlace('agents'); void conversation.refreshAgents()}} />
      : place === 'agents' ? <Agents api={api} state={state} offers={surfaces.value?.offers ?? []} renderOffer={offerButton}
        open={id => {void showInstance(conversation.select(id))}} launch={id => {void showInstance(conversation.launch(id))}}
        remove={id => conversation.removeAgent(id)} refresh={() => conversation.refreshAgents()}
        configure={() => {setSettingsTab('components'); setPlace('settings')}} /> : place === 'surface' && (surface || offer) ? <WorkArea title={offer?.title ?? surfaces.value?.items.find(item=>item.surface===surface?.surface)?.title ?? 'Interface'}
      close={()=>setPlace('resources')}>
      {offer ? <OfferView api={api} offer={offer} identity={environment.identity} /> : surface && <ScrollView style={{flex: 1}} contentContainerStyle={{padding: 24, gap: 12}}>
        <Surface key={`${surface.surface}/${surface.revision}`} api={api} source={surface} identity={environment.identity}
          {...(attachedInstance ? {onInstance: () => {void showInstance(conversation.selectInstance(attachedInstance.id))}} : {})} />
      </ScrollView>}
    </WorkArea> : place === 'service' ? <ServicePane key={serviceId} service={services.value?.items.find(item => item.id === serviceId)} api={api} connected={services.connected}
      close={() => { if (serviceId) void views.close(serviceId); setPlace('resources') }} /> : place === 'settings' ? <ScrollView ref={settingsScroll} style={{ flex: 1 }} contentContainerStyle={{ padding: 24, gap: 24, width: '100%', maxWidth: 880, alignSelf: 'center' }}>
      <Text style={{ color: color.ink, fontSize: 24, fontWeight: '600' }}>Settings</Text>
      <View testID="settings-tabs" style={{flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingBottom: 14, borderBottomColor: color.border, borderBottomWidth: 1}}>
        <Button label="General" icon="options-outline" selected={settingsTab === 'general'} onPress={() => {setSettingsTab('general'); settingsScroll.current?.scrollTo({y: 0, animated: false})}} />
        {state.resources?.includes('components') && <Button label="Components" icon="cube-outline" selected={settingsTab === 'components'} onPress={() => {setSettingsTab('components'); settingsScroll.current?.scrollTo({y: 0, animated: false})}} />}
        {state.resources?.includes('secrets') && <Button label="Secrets" icon="key-outline" selected={settingsTab === 'secrets'} onPress={() => {setSettingsTab('secrets'); settingsScroll.current?.scrollTo({y: 0, animated: false})}} />}
      </View>
      {settingsTab === 'components' && state.resources?.includes('components') ? <>
        {!!assembly.value?.pending.length && <View style={{gap: 8, padding: 16, borderRadius: 14, backgroundColor: color.notice}}>
          <Text style={{color: color.noticeInk, fontWeight: '600'}}>Finish setup to use your agents</Text>
          <Text style={{color: color.noticeInk, lineHeight: 21}}>Some agents need a configured connection. Open the relevant component below, then apply your changes.</Text>
          <Details>{assembly.value.pending.map(item => <Text key={item.id} selectable style={{color: color.noticeInk, fontSize: 12}}>{item.id}: {item.reason}</Text>)}</Details>
        </View>}
        <ComponentSettings api={api} onNavigate={() => settingsScroll.current?.scrollTo({y: 0, animated: false})} {...(reopen ? {apply: reopen} : {})} />
      </> : settingsTab === 'secrets' && state.resources?.includes('secrets') ? <SecretSettings api={api} /> : <>
      <View style={{ gap: 12 }}><Text style={{ color: color.secondary, fontSize: 13 }}>Appearance</Text>
        <View style={{ flexDirection: 'row', gap: 8 }}>{(['system', 'light', 'dark'] as ThemeMode[]).map(value => <Button key={value} label={value[0]!.toUpperCase() + value.slice(1)} selected={mode === value} onPress={() => setMode(value)} />)}</View>
        {!!themeError && <Text style={{ color: color.danger }}>{themeError}</Text>}
      </View>
      <Details label="Connection details"><Text selectable style={{color: color.secondary, fontSize: 12}}>Machine: {state.machineId ?? 'Not connected'}</Text></Details>
      <View style={{ alignItems: 'flex-start' }}><Button label="Disconnect" icon="log-out-outline" disabled={!!state.resetting} onPress={disconnect} /></View>
      {state.resettable && <View style={{ gap: 10, maxWidth: 560, borderTopWidth: 1, borderColor: color.border, paddingTop: 24 }}>
        <Text style={{ color: color.danger, fontSize: 16, fontWeight: '600' }}>Reset machine</Text>
        <Text style={{ color: color.secondary, lineHeight: 21 }}>Stop current work, erase this machine's chat, history, attachments and workspace files, and start a fresh assistant. API keys, browser sign-ins and appearance settings are kept.</Text>
        {confirmReset && <Text style={{ color: color.danger }}>This cannot be undone. Files outside the machine workspace are not affected.</Text>}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {confirmReset ? <>
            <Button label={state.resetting ? 'Resetting machine…' : 'Erase and restart'} disabled={!!state.resetting} onPress={() => { void conversation.reset().then(() => { setConfirmReset(false); if (conversation.snapshot().status === 'connected') setPlace('instance') }) }} />
            <Button label="Cancel reset" disabled={!!state.resetting} onPress={() => setConfirmReset(false)} />
          </> : <Button label="Reset machine" icon="trash-outline" disabled={state.status !== 'connected'} onPress={() => setConfirmReset(true)} />}
        </View>
        {!!state.error && <Text accessibilityRole="alert" style={{ color: color.danger }}>{state.error}</Text>}
        {state.status === 'offline' && !!state.error && <Button label="Reconnect" onPress={() => { void conversation.connect() }} />}
      </View>}
      </>}
    </ScrollView> : <InstanceView key={`${state.machineId}/${state.generation}/${state.instanceId??''}`} api={api} state={state} environment={environment} services={services.value?.items ?? []}
      {...(dedicated ? environment.presentation.close ? {close:()=>{void environment.presentation.close!()}} : {}
        : state.instanceId ? {close:()=>{void views.close(state.instanceId!);setPlace('resources')}} : {})}>
    {onOpen=><KeyboardAvoidingView style={{ flex: 1, minWidth: 0 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <ScrollView {...scroll} accessibilityLabel="Conversation history" style={{ flex: 1 }} contentContainerStyle={{ width: '100%', maxWidth: 760, alignSelf: 'center', paddingHorizontal: 18, paddingTop: 16, paddingBottom: composerHeight + 64, gap: 10 }}>
          {!state.messages.length && <Text style={{ color: color.muted, fontSize: 13, textAlign: 'center', paddingTop: 36 }}>{!agent ? 'Your machine is ready. Open an agent to begin.' : agent.conversation ? 'Send a message or bring a file to work on.' : 'No conversation interface. View the result in Activity.'}</Text>}
        {state.messages.map((message, index) => message.role === 'progress'
          ? <Progress key={message.id} lines={message.content} working={working && index === state.messages.length - 1 && !state.preview} />
          : <Message key={message.id} value={message.content} mine={message.role === 'user'} onOpen={onOpen} api={api} source={message.source}
          renderSurface={(source, index) => <Surface key={`${state.machineId}/${state.generation}/${message.id}/${index}/${source.surface}/${source.revision}`} api={api} source={source} identity={environment.identity} conversation
            autoOpen={() => conversation.claimPresentation(message.id, index)} />} />)}
        {state.pending && !state.messages.some(message => message.id === state.pending!.id) && <View style={{ gap: 5, alignItems: 'flex-end' }}>
          <Message value={state.pending.content} mine provisional onOpen={onOpen} /><Text style={{ color: color.muted, fontSize: 11 }}>{state.sending ? 'Sending…' : 'Delivery unconfirmed'}</Text>
        </View>}
        {!!state.preview && <Message value={state.preview} mine={false} provisional onOpen={onOpen} api={api} source={state.previewSource} renderSurface={()=>null} />}
        {state.status === 'offline' && !state.error && <Text style={{ color: color.muted, fontSize: 12 }}>Connection interrupted. Reconnecting automatically…</Text>}
        {working && !state.preview && state.messages.at(-1)?.role !== 'progress' && <View style={{ alignSelf: 'flex-start', padding: 15, borderRadius: 18, backgroundColor: color.bubbleIn }}><ActivityIndicator accessibilityLabel="Working" size="small" color={color.accent} /></View>}
        {!!state.error && <View accessibilityRole="alert" style={{ backgroundColor: color.notice, borderRadius: 16, padding: 14, gap: 8 }}>
          <Text selectable style={{ color: color.noticeInk, fontSize: 13 }}>{state.error}</Text>
          {state.status === 'offline' && <Button label="Reconnect" onPress={() => { void conversation.connect() }} />}
          {!!state.pending && !state.sending && <Button label="Retry delivery" onPress={() => { void conversation.send() }} />}
        </View>}
      </ScrollView>
      {!atBottom && <View style={{ position: 'absolute', bottom: composerHeight + 7, alignSelf: 'center', backgroundColor: color.surface, borderRadius: 22 }}><Button label="Latest messages" icon="arrow-down" compact onPress={scrollToEnd} /></View>}
      {agent?.conversation && <Composer conversation={conversation} state={state} environment={environment} onHeight={setComposerHeight} />}
    </KeyboardAvoidingView>}</InstanceView>}
  </View>
}
