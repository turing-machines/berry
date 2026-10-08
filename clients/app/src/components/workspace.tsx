import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { BackHandler, ScrollView, Text, View } from 'react-native'
import { useTheme } from '../theme.tsx'
import { selectedAgent, type Client } from '../client.ts'
import type { Environment } from '../platform/contracts.ts'
import {Activity} from './activity.tsx'
import {ConversationFeed} from './conversation-feed.tsx'
import { Button } from './button.tsx'
import type { Api, PendingAgent } from '../../../shared/api.ts'
import { useResource } from '../resource.ts'
import {readComponents, readUI, readSchedules} from '../../../../server/observations.ts'
import {readServices, servicePresentation} from '../../../../server/presentation.ts'
import { ServicePane } from './service.tsx'
import { Views, serviceHasView } from '../views.ts'
import { Surface, type InterfaceOffer } from './surface.tsx'
import {InstanceView, OfferView} from './instance-view.tsx'
import {WorkArea} from './work-area.tsx'
import {Notifications, useNotifications} from './notifications.tsx'
import type { SurfaceReference } from '../../../../machine/ui/content.ts'
import {ComponentSettings, ComponentViewPane} from './component-settings.tsx'
import {SecretSettings} from './secret-settings.tsx'
import {CloudAccount} from './cloud-account.tsx'
import {AccountMachines} from './account-machines.tsx'
import {ApplicationShell, AppearanceSettings} from './application-shell.tsx'
import type {AccountController} from '../account.ts'
import {Agents} from './agents.tsx'
import {Resources, instanceStatus} from './resources.tsx'
import {useTaskbarPosition, type OpenView} from './navigation.tsx'
import {Home} from './home.tsx'
import {CollectionPage, Details, displayName} from './collection.tsx'
import {componentViewReference, offerReference, offerUnavailable, resolveComponentView, resolveOffer, type ComponentViewReference, type OfferReference} from '../presentation.ts'
import {formats} from '../platform/site-support'
import {componentCapabilities} from '../../../../machine/component-capabilities.ts'
import type {Destination} from '../../../shared/destination.ts'

type WorkspaceProps = {account: AccountController; environment: Environment; disconnect(): void; openHosted?(id: string): Promise<void>} &
  ({client: Client; api: Api; presented: number; reopen?(target?: Destination): Promise<void>} | {client?: undefined})

/** The application opens at Home, with or without a selected machine. Account
 * admission does not fabricate machine state or allocate a hosted process. */
export function Workspace(props: WorkspaceProps) {
  return props.client ? <MachineWorkspace {...props} /> : <UnconnectedWorkspace {...props} />
}

function UnconnectedWorkspace({account, environment, disconnect, openHosted}: WorkspaceProps) {
  const [place, setPlace] = useState<'home' | 'agents' | 'resources' | 'settings' | 'account'>('home')
  const taskbar = useTaskbarPosition(environment.storage)
  useEffect(() => {
    environment.presentation.title?.(place === 'home' ? '' : place === 'resources' ? 'History' : displayName({name: place}))
    if (place === 'home') return
    const back = BackHandler.addEventListener('hardwareBackPress', () => {setPlace('home'); return true})
    return () => back.remove()
  }, [environment, place])
  return <ApplicationShell account={account} position={taskbar.position} place={place} items={[]} navigate={setPlace}
    openAccount={() => setPlace('account')} settings={() => setPlace('settings')}>
    {place === 'account' ? <CloudAccount account={account} environment={environment} connect={disconnect} {...(openHosted ? {openHosted} : {})} />
      : place === 'settings' ? <CollectionPage title="Settings" description="Make Berry feel at home."><AppearanceSettings taskbar={taskbar} /></CollectionPage>
        : <CollectionPage title={place === 'home' ? 'Home' : place === 'agents' ? 'Agents' : 'History'}
          description={place === 'home' ? 'Choose a machine to open your conversation.'
            : place === 'agents' ? 'Connect a machine to use its installed agents.' : 'Connect a machine to view its retained conversations and work.'}>
          <AccountMachines account={account} identity={environment.identity} {...(openHosted ? {openHosted} : {})} expanded />
          <Button label="Connect to a machine" icon="link-outline" onPress={disconnect} />
        </CollectionPage>}
  </ApplicationShell>
}

function MachineWorkspace({ client, api, environment, disconnect, reopen, presented, account, openHosted }: { account: AccountController; presented: number; client: Client; api: Api; environment: Environment; disconnect(): void; reopen?(target?: Destination): Promise<void>; openHosted?(id: string): Promise<void> }) {
  const state = useSyncExternalStore(client.subscribe, client.snapshot)
  const dedicated = environment.presentation.dedicated
  const { color } = useTheme()
  const taskbar = useTaskbarPosition(environment.storage)
  const [place, setPlace] = useState<'home' | 'instance' | 'agents' | 'settings' | 'account' | 'service' | 'resources' | 'surface' | 'component'>(dedicated || environment.presentation.initial ? 'instance' : 'home')
  const homeId = state.home?.instanceId
  const isHome = !!homeId && state.instanceId === homeId
  // Navigation reads the retained startup instance, independently of old closed
  // view preferences. Background observations must not override a destination.
  const showHome = () => {setPlace('home'); void client.selectHome()}
  const [resourceTab, setResourceTab] = useState<'recent' | 'tools' | 'scheduled'>('recent')
  const [managedAgent, setManagedAgent] = useState<string>()
  const showResources = (tab: 'recent' | 'tools' | 'scheduled') => {setResourceTab(tab); setPlace('resources'); void client.refreshAgents()}
  const showAgents = (id?: string) => {setManagedAgent(id); setPlace('agents'); void client.refreshAgents()}
  const [configuredComponent, setConfiguredComponent] = useState<string>()
  const configure = (required?: readonly string[]) => {
    const owners = Array.isArray(required) ? components.value?.selections.filter(item => item.selection
      && componentCapabilities(item.selection.package, item.id).some(id => required.includes(id))) ?? [] : []
    setConfiguredComponent(owners.length === 1 ? owners[0]!.id : undefined)
    setSettingsTab('components'); setPlace('settings')
  }
  const [selectedComponent, setSelectedComponent] = useState<ComponentViewReference>()
  useEffect(() => {
    if (dedicated || place === 'home') return
    const back = BackHandler.addEventListener('hardwareBackPress', () => {showHome(); return true})
    return () => back.remove()
  }, [dedicated, place])
  const [settingsTab, setSettingsTab] = useState<'general' | 'components' | 'secrets'>('general')
  const settingsScroll = useRef<ScrollView>(null)
  const components = useResource(api, 'components', state.resources?.includes('components') ?? false, readComponents)
  const componentView = selectedComponent ? resolveComponentView(components.value?.activation.views ?? [], selectedComponent) : undefined
  const pendingAgents: PendingAgent[] = (state.pending ?? []).flatMap(item => item.agents.map(agent =>
    ({...agent, pending: true as const, available: false as const, installation: item.id, version: item.version, reason: item.reason})))
  const [surface, setSurface] = useState<SurfaceReference>()
  const [selectedOffer, setSelectedOffer] = useState<OfferReference>()
  const surfaces = useResource(api, 'ui', !dedicated && (state.resources?.includes('ui') ?? false), readUI)
  const offer = selectedOffer ? resolveOffer(surfaces.value?.offers ?? [], selectedOffer) : undefined
  const openInterface = (offer: InterfaceOffer) => {
    setSurface(undefined); setSelectedOffer(offerReference(offer)); setPlace('surface')
  }
  const offerButton = (offer: InterfaceOffer) => offer.scope === 'instance' && !offer.instanceId
    ? <Text key={`${offer.root}/${offer.name}`} style={{color: color.muted}}>Open an agent instance to use {offer.title}.</Text>
    : <View key={JSON.stringify(offerReference(offer))}><Button label={`Open graphical interface: ${offer.title}`} icon="globe-outline"
      disabled={!!offerUnavailable(offer,formats,api.sameHost) || !surfaces.connected || state.status !== 'connected' || !!state.resetting} onPress={() => {void openInterface(offer)}} />
      {!!offerUnavailable(offer,formats,api.sameHost) && <Text style={{color:color.secondary}}>{offerUnavailable(offer,formats,api.sameHost)}</Text>}</View>
  const views = useMemo(() => new Views(environment.storage, `${state.machineId}/${state.generation}/${environment.presentation.viewId}/closed-views`, api.url), [api, environment, state.machineId, state.generation])
  const viewState = useSyncExternalStore(views.subscribe, views.snapshot)
  useEffect(() => { void views.load() }, [views])
  const showService = (id: string) => { void views.open(id); setServiceId(id); setPlace('service') }
  const showInstance = async (operation: Promise<void>) => {
    await operation
    const next = client.snapshot()
    if (next.status !== 'connected' || next.error) return
    if (next.instanceId && next.instanceId !== next.home?.instanceId) await views.open(next.instanceId)
    setPlace(!dedicated && next.instanceId === next.home?.instanceId ? 'home' : 'instance')
  }
  const [serviceId, setServiceId] = useState<string>()
  const services = useResource(api, 'services', state.resources?.includes('services') ?? false, readServices)
  useEffect(() => {
    if (place === 'service' && services.connected && services.value?.items.some(item => item.id === serviceId && !serviceHasView(item))) {
      setServiceId(undefined); setResourceTab('tools'); setPlace('resources')
    }
  }, [place, serviceId, services.value, services.connected])
  const schedules = useResource(api, 'schedules', !dedicated && (state.resources?.includes('schedules') ?? false), readSchedules)
  const [scheduleError, setScheduleError] = useState('')
  const notifications = useNotifications(api, environment, !dedicated && (state.resources?.includes('notifications') ?? false))
  const hasAccount = !dedicated
  const [confirmReset, setConfirmReset] = useState(false)
  useEffect(() => {
    setConfirmReset(false); setServiceId(undefined); setSelectedComponent(undefined); setSurface(undefined); setSelectedOffer(undefined)
    setPlace(dedicated || environment.presentation.initial ? 'instance' : 'home')
  }, [state.machineId, state.generation])
  useEffect(() => {
    if (!presented) return
    if (state.instanceId && !isHome) void views.open(state.instanceId)
    setPlace(!dedicated && isHome ? 'home' : 'instance')
  }, [presented])
  const agent = selectedAgent(state)
  const installedAgent = state.agents?.find(item => item.id === state.agentId)
  useEffect(() => {environment.presentation.title?.(place === 'instance' ? agent?.title ?? agent?.name ?? '' : place === 'home' ? '' : place === 'resources' ? {recent: 'History', tools: 'Tools', scheduled: 'Scheduled'}[resourceTab] : displayName({name: place}))}, [environment, agent?.title, agent?.name, place, resourceTab])
  const attachedInstance = state.instances?.find(item => item.id === surfaces.value?.items.find(item => item.surface === surface?.surface)?.instanceId)
  const closeInstance = (id: string) => {if (id === homeId) return; void views.close(id); if (place === 'instance' && state.instanceId === id) showHome()}
  const closeService = (id: string) => {void views.close(id); if (place === 'service' && serviceId === id) showHome()}
  const entries: OpenView[] = [
    ...(state.instances ?? []).filter(item => item.id !== homeId).map(item => {
      const title = item.title ?? item.name, peers = (state.instances ?? []).filter(other => (other.title ?? other.name) === title)
      const suffix = peers.length > 1 ? ` ${peers.findIndex(other => other.id === item.id) + 1}` : ''
      return {id: item.id, title: displayName(item) + suffix, iconLabel: displayName(item), label: `Switch to ${title}${suffix}`,
        status: instanceStatus(item), attention: !item.available || item.status === 'unknown' || item.outcome?.status === 'failed',
        selected: place === 'instance' && item.id === state.instanceId, disabled: !!state.resetting || !!state.selecting,
        open: () => {void showInstance(client.selectInstance(item.id))}}
    }),
    ...(services.value?.items ?? []).filter(item => !item.instanceId && serviceHasView(item)).map(item => ({
      id: item.id, title: item.name, label: `Switch to ${item.name}`, icon: servicePresentation(item) === 'web/1' ? 'globe-outline' as const : servicePresentation(item) === 'terminal/1' ? 'terminal-outline' as const : 'pulse-outline' as const,
      status: {starting: 'Starting', running: 'Running', stopped: 'Stopped', completed: 'Finished', failed: 'Failed', unknown: 'Status unavailable'}[item.status],
      attention: ['failed', 'unknown'].includes(item.status),
      selected: place === 'service' && serviceId === item.id, disabled: false, open: () => showService(item.id),
    })),
  ]
  const liveIds = JSON.stringify([
    ...(state.instances ?? []).filter(item => item.id !== homeId && ['idle', 'running'].includes(item.status)).map(item => item.id),
    ...(services.value?.items ?? []).filter(item => !item.instanceId && serviceHasView(item)).map(item => item.id),
  ])
  useEffect(() => {if (!dedicated && viewState.ready) void views.observe(JSON.parse(liveIds))}, [views, viewState.ready, liveIds, dedicated])
  const opened = viewState.ready ? entries.filter(item => viewState.opened.includes(item.id)) : []
  if (selectedComponent) opened.push({id: `component:${selectedComponent.owner}/${selectedComponent.id}`, title: componentView?.title ?? 'Component interface',
    label: `Switch to ${componentView?.title ?? 'component interface'}`, icon: 'cube-outline', status: componentView?.available ? 'Open' : 'Unavailable',
    attention: !componentView?.available, selected: place === 'component', disabled: false, open: () => setPlace('component')})
  if (surface || selectedOffer) {
    const title = offer?.title ?? surfaces.value?.items.find(item => item.surface === surface?.surface)?.title ?? 'Interface'
    opened.push({id: 'surface:' + (surface?.surface ?? JSON.stringify(selectedOffer)), title, label: `Switch to ${title}`,
      icon: 'albums-outline', status: 'Open', attention: false, selected: place === 'surface', disabled: false,
      open: () => setPlace('surface')})
  }
  return <View style={{ flex: 1, minHeight: 0, backgroundColor: color.ground }}>
    {!!viewState.error && <View accessibilityRole="alert" style={{padding: 12, gap: 4, backgroundColor: color.notice}}>
      <Text style={{color: color.noticeInk}}>Your view preferences could not be saved or restored.</Text>
      <Details><Text selectable style={{color: color.noticeInk}}>{viewState.error}</Text></Details>
    </View>}
    <ApplicationShell account={account} position={taskbar.position} place={place} items={opened} dedicated={dedicated}
      navigate={next => {if (next === 'home') showHome(); else if (next === 'resources') showResources('recent'); else if (next === 'agents') showAgents(); else setPlace(next)}}
      openAccount={() => setPlace('account')} settings={() => {setSettingsTab('general'); setPlace('settings')}}
      notifications={state.resources?.includes('notifications') && <Notifications key={`${state.machineId}/${state.generation}`} api={api} feed={notifications} />}>
    {place === 'account' && hasAccount ? <CloudAccount account={account} environment={environment}
      {...(openHosted ? {openHosted} : {})}
      secrets={() => {setSettingsTab('secrets'); setPlace('settings')}} {...(reopen ? {apply: reopen} : {})} />
      : place === 'home' && !isHome ? <Home state={state} pendingAgents={pendingAgents} agents={showAgents}
      configure={configure} retry={() => {void client.connect()}} />
      : place === 'component' && selectedComponent ? componentView ? <ComponentViewPane key={JSON.stringify(selectedComponent)} api={api} view={componentView} environment={environment} close={() => {setSelectedComponent(undefined); showResources('tools')}} />
        : <WorkArea title="Component interface" close={() => {setSelectedComponent(undefined); showResources('tools')}}><Text accessibilityRole="alert" style={{padding:20,color:color.secondary}}>The selected component interface is no longer available.</Text></WorkArea>
      : place === 'resources' ? <Resources state={state} environment={environment} tab={resourceTab} navigate={showResources}
        componentViews={components.value?.activation.views ?? []} surfaces={surfaces.value?.items ?? []} pending={surfaces.value?.pending ?? []}
        services={services.value?.items ?? []} schedules={schedules.value?.items ?? []} schedulesConnected={schedules.connected}
        error={scheduleError || schedules.value?.error || viewState.error || ''}
        openInstance={id => {void showInstance(client.selectInstance(id))}} openComponent={view => {setSelectedComponent(componentViewReference(view)); setPlace('component')}}
        openSurface={view => {setSelectedOffer(undefined); setSurface({surface: view.surface, revision: view.revision}); setPlace('surface')}} openService={showService}
        pauseSchedule={id => {setScheduleError(''); void api.resource('schedules', new AbortController().signal, {id}).catch(error => setScheduleError(error instanceof Error ? error.message : 'Pause failed'))}}
        openAgents={showAgents} />
      : place === 'agents' ? <Agents api={api} environment={environment} state={state} pendingAgents={pendingAgents} initialAgent={managedAgent} offers={surfaces.value?.offers ?? []} renderOffer={offerButton}
        open={id => {void showInstance(client.select(id))}} launch={id => {void showInstance(client.launch(id))}}
        remove={id => client.removeAgent(id)} refresh={() => client.refreshAgents()}
        {...(reopen ? {apply: async (id: string) => {
          if (!state.machineId || state.generation === undefined) throw new Error('Machine identity is unavailable')
          await reopen({kind: 'agent', id, machineId: state.machineId, generation: state.generation})
        }} : {})}
        configure={configure} /> : place === 'surface' && (surface || selectedOffer) ? <WorkArea title={offer?.title ?? surfaces.value?.items.find(item=>item.surface===surface?.surface)?.title ?? 'Interface'}
      close={()=>{setSurface(undefined); setSelectedOffer(undefined); showResources('tools')}}>
      {selectedOffer ? surfaces.connected ? <OfferView api={api} offer={offer} identity={environment.identity} />
        : <Text accessibilityRole="alert" style={{padding:20,color:color.secondary}}>{surfaces.error || 'Reconnecting to the interface owner…'}</Text> : surface && <ScrollView style={{flex: 1}} contentContainerStyle={{padding: 24, gap: 12}}>
        <Surface key={`${surface.surface}/${surface.revision}`} api={api} source={surface} identity={environment.identity}
          {...(attachedInstance ? {onInstance: () => {void showInstance(client.selectInstance(attachedInstance.id))}} : {})} />
      </ScrollView>}
    </WorkArea> : place === 'service' ? <ServicePane key={serviceId} service={services.value?.items.find(item => item.id === serviceId)} api={api} connected={services.connected}
      close={() => { if (serviceId) closeService(serviceId) }} /> : place === 'settings' ? <ScrollView ref={settingsScroll} style={{ flex: 1 }} contentContainerStyle={{ padding: 24, gap: 24, width: '100%', maxWidth: 880, alignSelf: 'center' }}>
      <Text style={{ color: color.ink, fontSize: 24, fontWeight: '600' }}>Settings</Text>
      <View testID="settings-tabs" style={{flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingBottom: 14, borderBottomColor: color.border, borderBottomWidth: 1}}>
        <Button label="General" icon="options-outline" selected={settingsTab === 'general'} onPress={() => {setSettingsTab('general'); settingsScroll.current?.scrollTo({y: 0, animated: false})}} />
        {state.resources?.includes('components') && <Button label="Components" icon="cube-outline" selected={settingsTab === 'components'} onPress={() => {setSettingsTab('components'); settingsScroll.current?.scrollTo({y: 0, animated: false})}} />}
        {state.resources?.includes('secrets') && <Button label="Secrets" icon="key-outline" selected={settingsTab === 'secrets'} onPress={() => {setSettingsTab('secrets'); settingsScroll.current?.scrollTo({y: 0, animated: false})}} />}
        {hasAccount && <Button label="Account" icon="person-circle-outline" onPress={() => setPlace('account')} />}
      </View>
      {settingsTab === 'components' && state.resources?.includes('components') ? <>
        {!!state.pending?.length && <View style={{gap: 8, padding: 16, borderRadius: 14, backgroundColor: color.notice}}>
          <Text style={{color: color.noticeInk, fontWeight: '600'}}>Finish setup to use your agents</Text>
          <Text style={{color: color.noticeInk, lineHeight: 21}}>Some agents need a configured connection. Open the relevant component below, then apply your changes.</Text>
          <Details>{state.pending.map(item => <Text key={item.id} selectable style={{color: color.noticeInk, fontSize: 12}}>{item.id}: {item.reason}</Text>)}</Details>
        </View>}
        <ComponentSettings api={api} initialComponent={configuredComponent} onNavigate={() => settingsScroll.current?.scrollTo({y: 0, animated: false})} {...(reopen ? {apply: reopen} : {})} />
      </> : settingsTab === 'secrets' && state.resources?.includes('secrets') ? <SecretSettings api={api} />
        : <>
      <AppearanceSettings taskbar={taskbar} />
      <Details label="Advanced settings">
      <Details label="Connection details"><Text selectable style={{color: color.secondary, fontSize: 13}}>Machine: {state.machineId ?? 'Not connected'}</Text></Details>
      <View style={{ alignItems: 'flex-start' }}><Button label="Disconnect" icon="log-out-outline" disabled={!!state.resetting} onPress={disconnect} /></View>
      {state.resettable && <View style={{ gap: 10, maxWidth: 560, borderTopWidth: 1, borderColor: color.border, paddingTop: 24 }}>
        <Text style={{ color: color.danger, fontSize: 16, fontWeight: '600' }}>Reset machine</Text>
        <Text style={{ color: color.secondary, lineHeight: 21 }}>Erase this machine's conversations, history, attachments and workspace files, then reopen it. Your account, sign-in, Cloud server, configured connections, API keys and appearance settings are kept. Other machines on your account are not affected.</Text>
        {confirmReset && <Text style={{ color: color.danger }}>This cannot be undone. Files outside the machine workspace are not affected.</Text>}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {confirmReset ? <>
            <Button label={state.resetting ? 'Resetting machine…' : 'Erase and restart'} disabled={!!state.resetting} onPress={() => { void client.reset().then(() => { setConfirmReset(false); if (client.snapshot().status === 'connected') setPlace('home') }) }} />
            <Button label="Cancel reset" disabled={!!state.resetting} onPress={() => setConfirmReset(false)} />
          </> : <Button label="Reset machine" icon="trash-outline" disabled={state.status !== 'connected'} onPress={() => setConfirmReset(true)} />}
        </View>
        {!!state.error && <Text accessibilityRole="alert" style={{ color: color.danger }}>{state.error}</Text>}
        {state.status === 'offline' && !!state.error && <Button label="Reconnect" onPress={() => { void client.connect() }} />}
      </View>}
      </Details>
      </>}
    </ScrollView> : <InstanceView key={`${state.machineId}/${state.generation}/${state.instanceId??state.agentId??''}`} api={api} state={state} environment={environment} services={services.value?.items ?? []}
      componentViews={components.value?.activation.views ?? []}
      newConversation={!dedicated && !isHome && installedAgent?.available && installedAgent.conversation ? () => {void showInstance(client.launch(installedAgent.id))} : undefined}
      manage={!dedicated && installedAgent ? () => showAgents(installedAgent.id) : undefined}
      {...(dedicated ? environment.presentation.close ? {close:()=>{void environment.presentation.close!()}} : {}
        : state.instanceId && !isHome ? {close:()=>closeInstance(state.instanceId!)} : {})}>
    {onOpen => client.conversation ? <ConversationFeed conversation={client.conversation} api={api} environment={environment} onOpen={onOpen} />
      : <Activity api={api} executionId={state.executionId} output={state.execution?.port?.output ? {cursor: state.execution.portCursor, environment, onOpen} : undefined} />}</InstanceView>}
    </ApplicationShell>
  </View>
}
