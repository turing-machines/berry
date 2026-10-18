import {SettingsPage} from '../ui/settings.tsx'
import {Notice} from '../ui/notice.tsx'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import {AppState, BackHandler, ScrollView, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import { useStyle } from '../ui/style.tsx'
import {findThread, selectedHome, type Client, type Snapshot} from '../client.ts'
import type { Environment, Startup } from '../platform/contracts.ts'
import { Button } from '../ui/button.tsx'
import {Loading, MachineProgress} from './startup.tsx'
import type { Api, PendingAgent } from '../../../shared/api.ts'
import { useResource } from '../resource.ts'
import {readComponents, readUI, readSchedules} from '../../../../server/observations.ts'
import {readServices, servicePresentation} from '../../../../server/presentation.ts'
import { ServicePane } from './service.tsx'
import { Views, seenRevisions, serviceHasView, serviceJoins, sessionJoins, unseenAttention, viewScope } from '../views.ts'
import { Surface, type InterfaceOffer } from './surface.tsx'
import {AgentWorkspace, OfferView} from './thread-view.tsx'
import {RetainedWork} from './retained-work.tsx'
import {WorkArea} from './work-area.tsx'
import {Notifications, useNotifications} from './notifications.tsx'
import type { SurfaceReference } from '../../../../machine/ui/content.ts'
import {ComponentSettings, ComponentViewPane} from './component-settings.tsx'
import {SecretSettings} from './secret-settings.tsx'
import {CloudAccount} from './cloud-account.tsx'
import {ApplicationShell, AppearanceSettings, StartupSettings} from './application-shell.tsx'
import type {AccountController} from '../account.ts'
import {Agents} from './agents.tsx'
import {Resources} from './resources.tsx'
import {useTaskbarPosition, type OpenView} from './navigation.tsx'
import {Home} from './home.tsx'
import {Details, displayName} from '../ui/collection.tsx'
import {threadStatus, componentViewReference, offerReference, offerUnavailable, resolveComponentView, resolveOffer, type ComponentViewReference, type OfferReference} from '../presentation.ts'
import {formats} from '../platform/site-support'
import {componentCapabilities} from '../../../../machine/component-capabilities.ts'
import type {Destination} from '../../../../machine/ports/destination.ts'
import type {Session} from '../../../../server/protocol.ts'

/** One workspace for every client and every machine location. Entry resolves a
 * verified connection before mounting machine-backed content. The shell and
 * account remain available throughout connection and restoration. */
const pendingSnapshot: Snapshot = {status: 'connecting'}
const noSubscription = () => () => {}
const pendingState = () => pendingSnapshot

export function Workspace({ client, api, environment, disconnect, reopen, presented, account, openHosted, waiting, startup }: { waiting?(place: string, connectionError?: string): ReactNode; account: AccountController; presented: number; client?: Client | undefined; api?: Api | undefined; environment: Environment; disconnect(): void; reopen?(target?: Destination): Promise<void>; openHosted?(id: string): Promise<void>; startup?: Startup }) {
  const state = useSyncExternalStore(client?.subscribe ?? noSubscription, client?.snapshot ?? pendingState)
  const dedicated = environment.presentation.dedicated
  const { color, scaled, radius, font } = useStyle()
  const taskbar = useTaskbarPosition(environment.storage)
  const [place, setPlace] = useState<'home' | 'session' | 'agents' | 'settings' | 'account' | 'service' | 'resources' | 'surface' | 'component'>(dedicated || environment.presentation.initial ? 'session' : 'home')
  const homeId = state.home?.sessionId
  const isHome = selectedHome(state)
  const observes = (name: string) => !state.resetting && (state.resources?.includes(name) ?? false)
  // Navigation reads the retained startup session, independently of old closed
  // view preferences. Background observations must not override a destination.
  const showHome = () => {setPlace('home'); void client?.selectHome()}
  const [resourceTab, setResourceTab] = useState<'recent' | 'tools' | 'scheduled'>('recent')
  const [managedAgent, setManagedAgent] = useState<string>()
  const showResources = (tab: 'recent' | 'tools' | 'scheduled') => {setResourceTab(tab); setPlace('resources'); void client?.refreshAgents()}
  const showAgents = (id?: string) => {setManagedAgent(id); setPlace('agents'); void client?.refreshAgents()}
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
  // The focused conversation loads first; data for views out of focus follows
  // it once per machine generation, without resubscribing on every switch.
  const [settled, setSettled] = useState(false)
  useEffect(() => {setSettled(false)}, [state.machineId, state.generation])
  useEffect(() => {if (state.status === 'connected' && state.selecting === false) setSettled(true)}, [state.status, state.selecting])
  const components = useResource(api, 'components', settled && observes('components'), readComponents)
  const componentView = selectedComponent ? resolveComponentView(components.value?.activation.views ?? [], selectedComponent) : undefined
  const pendingAgents: PendingAgent[] = (state.pending ?? []).flatMap(item => item.agents.map(agent =>
    ({...agent, pending: true as const, available: false as const, installation: item.id, version: item.version, reason: item.reason})))
  const [surface, setSurface] = useState<SurfaceReference>()
  const [selectedOffer, setSelectedOffer] = useState<OfferReference>()
  const surfaces = useResource(api, 'ui', settled && !dedicated && observes('ui'), readUI)
  const offer = selectedOffer ? resolveOffer(surfaces.value?.offers ?? [], selectedOffer) : undefined
  const openInterface = (offer: InterfaceOffer) => {
    setSurface(undefined); setSelectedOffer(offerReference(offer)); setPlace('surface')
  }
  const offerButton = (offer: InterfaceOffer) => offer.scope === 'session' && !offer.sessionId
    ? <Text key={`${offer.root}/${offer.name}`} style={{color: color.muted}}>Open a session of this agent to use {offer.title}.</Text>
    : <View key={JSON.stringify(offerReference(offer))}><Button label={`Open graphical interface: ${offer.title}`} icon="globe"
      disabled={!!offerUnavailable(offer,formats,(api?.sameHost ?? false)) || !surfaces.connected || state.status !== 'connected' || !!state.resetting} onPress={() => {void openInterface(offer)}} />
      {!!offerUnavailable(offer,formats,(api?.sameHost ?? false)) && <Text style={{color:color.secondary}}>{offerUnavailable(offer,formats,(api?.sameHost ?? false))}</Text>}</View>
  const views = useMemo(() => new Views(environment.storage, viewScope(state.machineId ?? '', state.generation ?? 0, environment.presentation.viewId)), [environment, state.machineId, state.generation])
  const viewState = useSyncExternalStore(views.subscribe, views.snapshot)
  useEffect(() => { if (state.machineId) void views.load() }, [views, state.machineId])
  const showService = (id: string) => { void views.open(id); setServiceId(id); setPlace('service') }
  const showSession = async (operation: Promise<void> | undefined) => {
    if (!client || !operation) return
    await operation
    const next = client.snapshot()
    if (next.status !== 'connected' || next.error) return
    if (next.threadId && next.threadId !== next.home?.sessionId) await views.open(next.threadId)
    setPlace(!dedicated && next.threadId === next.home?.sessionId ? 'home' : 'session')
  }
  const [serviceId, setServiceId] = useState<string>()
  const services = useResource(api, 'services', settled && observes('services'), readServices)
  useEffect(() => {
    if (place === 'service' && services.connected && services.value?.items.some(item => item.id === serviceId && !serviceHasView(item))) {
      setServiceId(undefined); setResourceTab('tools'); setPlace('resources')
    }
  }, [place, serviceId, services.value, services.connected])
  const schedules = useResource(api, 'schedules', settled && !dedicated && observes('schedules'), readSchedules)
  const notifications = useNotifications(api, environment, settled && !dedicated && observes('notifications'))
  const hasAccount = !dedicated
  const [confirmReset, setConfirmReset] = useState(false)
  useEffect(() => {
    setConfirmReset(false); setServiceId(undefined); setSelectedComponent(undefined); setSurface(undefined); setSelectedOffer(undefined)
    setPlace(previous => ['home', 'account', 'settings', 'agents', 'resources'].includes(previous) ? previous : dedicated || environment.presentation.initial ? 'session' : 'home')
  }, [state.machineId, state.generation])
  useEffect(() => {
    if (!presented) return
    if (state.threadId && !isHome) void views.open(state.threadId)
    setPlace(!dedicated && isHome ? 'home' : 'session')
  }, [presented])
  const installedAgent = state.agents?.find(item => item.id === state.agentId)
  const newConversation = client && !dedicated && !isHome && installedAgent?.available && installedAgent.conversation
    ? () => {void showSession(client.launch(installedAgent.id))} : undefined
  // A UI publication is attached to a thread; its owner is that thread's session.
  const attachedSession = state.sessions?.find(session => session.id === findThread(state.sessions,
    surfaces.value?.items.find(item => item.surface === surface?.surface)?.threadId)?.sessionId)
  const closeSession = (id: string) => {if (id === homeId) return; void views.close(id); if (place === 'session' && state.threadId === id) showHome()}
  const closeService = (id: string) => {void views.close(id); if (place === 'service' && serviceId === id) showHome()}
  const showWork = place === 'session' || place === 'home' && isHome
  // The session in view, and the thread beside it in its dock, are what the
  // person sees. Any other open session that finished or asks for them since
  // they last looked at it says so on its taskbar button until they look again.
  const companion = showWork && state.threadId ? viewState.interfaces?.[state.threadId]?.companion : undefined
  const watched = new Set(showWork && state.threadId ? [state.threadId, ...(companion ? [companion] : [])] : [])
  const attention = (item: Session) => unseenAttention(item, viewState.seen, watched)
  // The taskbar lists sessions; their threads appear inside them.
  const entries: OpenView[] = [
    ...(state.sessions ?? []).filter(item => item.id !== homeId).map(item => {
      // Home has its own button, so only listed conversations share a numbered title.
      const title = item.title ?? item.name, peers = (state.sessions ?? []).filter(other => other.id !== homeId && (other.title ?? other.name) === title)
      const suffix = peers.length > 1 ? ` ${peers.findIndex(other => other.id === item.id) + 1}` : ''
      return {id: item.id, title: displayName(item) + suffix, iconLabel: displayName(item), icons: item.icons, label: `Switch to ${title}${suffix}`,
        status: threadStatus(item).label, attention: attention(item),
        selected: place === 'session' && item.id === state.threadId, disabled: !!state.resetting || !!state.selecting,
        open: () => {void showSession(client?.selectSession(item.id))}}
    }),
    ...(services.value?.items ?? []).filter(item => !item.sessionId && serviceHasView(item)).map(item => ({
      id: item.id, title: displayName(item), label: `Switch to ${item.name}`, icon: servicePresentation(item) === 'web/1' ? 'globe' as const : servicePresentation(item) === 'terminal/1' ? 'terminal' as const : 'activity' as const,
      status: {starting: 'Starting', running: 'Running', stopped: 'Stopped', completed: 'Finished', failed: 'Failed', unknown: 'Status unavailable'}[item.status],
      attention: item.status === 'failed' ? {label: 'Failed', problem: true} : item.status === 'unknown' ? {label: 'Status unavailable', problem: true} : undefined,
      selected: place === 'service' && serviceId === item.id, disabled: false, open: () => showService(item.id),
    })),
  ]
  const installed = new Set(state.agents?.flatMap(agent => agent.selection?.preparation ? [agent.selection.preparation] : []))
  const liveIds = JSON.stringify([
    ...(state.sessions ?? []).filter(item => item.id !== homeId && ['idle', 'running'].includes(item.status) && sessionJoins(item)).map(item => item.id),
    ...(services.value?.items ?? []).filter(item => serviceJoins(item, installed)).map(item => item.id),
  ])
  // A conversation that answers, or stops to ask the person something, while
  // they look elsewhere says so, as a chat app does: its work goes on when
  // they leave, and the notice brings them back exactly when it needs them.
  const statuses = useRef(new Map<string, string>())
  useEffect(() => {
    for (const item of state.sessions ?? []) {
      const before = statuses.current.get(item.id), watched = AppState.currentState === 'active' && (place === 'session' || place === 'home') && state.threadId === item.id
      const current = threadStatus(item)
      statuses.current.set(item.id, current.label)
      if (dedicated || watched || before === undefined || before === current.label) continue
      if (current.label === 'Needs your input') void environment.notify?.({title: displayName(item), text: 'Waiting for your answer.'}).catch(() => {})
      else if (item.status === 'idle' && before === 'Working')
        void environment.notify?.({title: displayName(item), text: item.preview ? `Replied to: ${item.preview}` : 'Replied.'}).catch(() => {})
    }
  }, [state.sessions])
  useEffect(() => {if (!dedicated && viewState.ready) void views.observe(JSON.parse(liveIds))}, [views, viewState.ready, liveIds, dedicated])
  const home = state.sessions?.find(item => item.id === homeId)
  const seen = JSON.stringify(viewState.ready ? seenRevisions((state.sessions ?? []).filter(item => item === home || viewState.opened.includes(item.id)), viewState.seen, watched) : {})
  useEffect(() => {
    const revisions: Record<string, number> = JSON.parse(seen)
    if (!dedicated && Object.keys(revisions).length) void views.see(revisions)
  }, [views, seen, dedicated])
  const opened = viewState.ready ? entries.filter(item => viewState.opened.includes(item.id)) : []
  if (state.resetting) return <Loading label="Resetting machine…" />
  if (selectedComponent) opened.push({id: `component:${selectedComponent.owner}/${selectedComponent.id}`, title: componentView?.title ?? 'Component interface',
    label: `Switch to ${componentView?.title ?? 'component interface'}`, icon: 'component', status: componentView?.available ? 'Open' : 'Unavailable',
    attention: componentView?.available ? undefined : {label: 'Unavailable', problem: true}, selected: place === 'component', disabled: false, open: () => setPlace('component')})
  if (surface || selectedOffer) {
    const title = offer?.title ?? surfaces.value?.items.find(item => item.surface === surface?.surface)?.title ?? 'Interface'
    opened.push({id: 'surface:' + (surface?.surface ?? JSON.stringify(selectedOffer)), title, label: `Switch to ${title}`,
      icon: 'interface', status: 'Open', attention: undefined, selected: place === 'surface', disabled: false,
      open: () => setPlace('surface')})
  }
  const feed = client?.conversation
  const selectedWork = !api || !client ? undefined : showWork ? {id: isHome ? 'home' : state.threadId ?? state.agentId ?? 'empty', render: (active: boolean) =>
    <AgentWorkspace api={api} state={state} feed={feed} active={active} environment={environment} services={services.value?.items ?? []}
      views={views} componentViews={components.value?.activation.views ?? []} newConversation={newConversation}
      manage={!dedicated && installedAgent ? () => showAgents(installedAgent.id) : undefined}
      manageAgent={!dedicated ? showAgents : undefined}
      {...(dedicated ? environment.presentation.close ? {close:()=>{void environment.presentation.close!()}} : {}
        : state.threadId && !isHome ? {close:()=>closeSession(state.threadId!)} : {})} />}
    : place === 'service' && serviceId ? {id: serviceId, render: () => <ServicePane service={services.value?.items.find(item => item.id === serviceId)} api={api} connected={services.connected}
      close={() => closeService(serviceId)} />}
    : place === 'component' && selectedComponent ? {id: `component:${selectedComponent.owner}/${selectedComponent.id}`, render: () => componentView
      ? <ComponentViewPane key={JSON.stringify(selectedComponent)} api={api} view={componentView} environment={environment} presentation={views} close={() => {setSelectedComponent(undefined); showResources('tools')}} />
      : <WorkArea title="Component interface" close={() => {setSelectedComponent(undefined); showResources('tools')}}><Text accessibilityRole="alert" style={{padding:scaled(20),color:color.secondary}}>The selected component interface is no longer available.</Text></WorkArea>}
    : place === 'surface' && (surface || selectedOffer) ? {id: 'surface:' + (surface?.surface ?? JSON.stringify(selectedOffer)), render: () => <WorkArea title={offer?.title ?? surfaces.value?.items.find(item=>item.surface===surface?.surface)?.title ?? 'Interface'}
      close={()=>{setSurface(undefined); setSelectedOffer(undefined); showResources('tools')}}>
      {selectedOffer ? surfaces.connected ? <OfferView api={api} offer={offer} identity={environment.identity} />
        : <Text accessibilityRole="alert" style={{padding:scaled(20),color:color.secondary}}>{surfaces.error || 'Reconnecting to the interface owner…'}</Text> : surface && <ScrollView style={{flex: 1}} contentContainerStyle={{padding: scaled(24), gap: scaled(12)}}>
        <Surface key={`${surface.surface}/${surface.revision}`} api={api} source={surface} identity={environment.identity}
          owner={attachedSession && {title: displayName(attachedSession), icons: attachedSession.icons, open: () => {void showSession(client.selectSession(attachedSession.id))}}} />
      </ScrollView>}
    </WorkArea>} : undefined
  return <View style={{ flex: 1, minHeight: 0, backgroundColor: color.ground }}>
    {!!viewState.error && <View accessibilityRole="alert" style={{padding: scaled(12), gap: scaled(4), backgroundColor: color.notice}}>
      <Text style={{color: color.noticeInk}}>Your view preferences could not be saved or restored.</Text>
      <Details><Text selectable style={{color: color.noticeInk}}>{viewState.error}</Text></Details>
    </View>}
    <ApplicationShell account={account} position={taskbar.position} place={place} items={opened} home={home && attention(home)} dedicated={dedicated}
      navigate={next => {if (next === 'home') showHome(); else if (next === 'resources') showResources('recent'); else if (next === 'agents') showAgents(); else setPlace(next)}}
      openAccount={() => setPlace('account')} settings={() => {setSettingsTab('general'); setPlace('settings')}}
      notifications={api && state.resources?.includes('notifications') && <Notifications key={`${state.machineId}/${state.generation}`} api={api} feed={notifications} />}>
    {place === 'account' && hasAccount ? !account.authenticated ? waiting?.(place) : <CloudAccount account={account} environment={environment}
      {...(openHosted ? {openHosted} : {})}
      secrets={() => {setSettingsTab('secrets'); setPlace('settings')}} {...(reopen ? {apply: reopen} : {})} />
 : null}
    {place === 'settings' ? <SettingsPage ref={settingsScroll} title="Settings" description="Make Berry work the way you do.">
      <View testID="settings-tabs" style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(6), paddingBottom: scaled(14), borderBottomColor: color.border, borderBottomWidth: 1}}>
        <Button label="General" icon="options" selected={settingsTab === 'general'} onPress={() => {setSettingsTab('general'); settingsScroll.current?.scrollTo({y: 0, animated: false})}} />
        {state.resources?.includes('components') && <Button label="Components" icon="component" selected={settingsTab === 'components'} onPress={() => {setSettingsTab('components'); settingsScroll.current?.scrollTo({y: 0, animated: false})}} />}
        {state.resources?.includes('secrets') && <Button label="Secrets" icon="key" selected={settingsTab === 'secrets'} onPress={() => {setSettingsTab('secrets'); settingsScroll.current?.scrollTo({y: 0, animated: false})}} />}
        {hasAccount && <Button label="Account" icon="account" onPress={() => setPlace('account')} />}
      </View>
      {api && settingsTab === 'components' && state.resources?.includes('components') ? <>
        {!!state.pending?.length && <View style={{gap: scaled(8), padding: scaled(16), borderRadius: radius(14), backgroundColor: color.notice}}>
          <Text style={{color: color.noticeInk, fontWeight: font.weight.semibold}}>Finish setup to use your agents</Text>
          <Text style={{color: color.noticeInk, lineHeight: scaled(21)}}>Some agents need a configured connection. Open the relevant component below, then apply your changes.</Text>
          <Details>{state.pending.map(item => <Text key={item.id} selectable style={{color: color.noticeInk, fontSize: scaled(12)}}>{item.id}: {item.reason}</Text>)}</Details>
        </View>}
        <ComponentSettings api={api} initialComponent={configuredComponent} onNavigate={() => settingsScroll.current?.scrollTo({y: 0, animated: false})} {...(reopen ? {apply: reopen} : {})} />
      </> : api && settingsTab === 'secrets' && state.resources?.includes('secrets') ? <SecretSettings api={api} />
        : <>
      {!!state.error && <Notice>{state.error}</Notice>}
      <AppearanceSettings taskbar={taskbar} />
      {environment.startAtLogin && <StartupSettings startAtLogin={environment.startAtLogin} />}
      <Details label="Advanced settings">
      <Details label="Connection details"><Text selectable style={{color: color.secondary, fontSize: scaled(13)}}>Machine: {state.machineId ?? 'Not connected'}</Text></Details>
      <View style={{ alignItems: 'flex-start' }}><Button label="Disconnect" icon="sign-out" disabled={!!state.resetting} onPress={disconnect} /></View>
      {client && state.resettable && <View style={{ gap: scaled(10), maxWidth: scaled(560), borderTopWidth: 1, borderColor: color.border, paddingTop: scaled(24) }}>
        <Text style={{ color: color.danger, fontSize: scaled(16), fontWeight: font.weight.semibold }}>Reset machine</Text>
        <Text style={{ color: color.secondary, lineHeight: scaled(21) }}>Erase this machine's conversations, work history, attachments and workspace files, then reopen it from its saved configuration. Installed agents, configured connections, API keys, account, sign-in, Cloud server and appearance settings are kept. Removed agents stay removed. Other machines on your account are not affected.</Text>
        {confirmReset && <Text style={{ color: color.danger }}>This cannot be undone. Files outside the machine workspace are not affected.</Text>}
        <View style={{ flexDirection: 'row', gap: scaled(8) }}>
          {confirmReset ? <>
            <Button label="Erase and restart" onPress={() => { void client.reset().then(() => { setConfirmReset(false); if (client.snapshot().status === 'connected') setPlace('home') }) }} />
            <Button label="Cancel reset" disabled={!!state.resetting} onPress={() => setConfirmReset(false)} />
          </> : <Button label="Reset machine" icon="delete" disabled={state.status !== 'connected'} onPress={() => setConfirmReset(true)} />}
        </View>
        {!!state.error && <Notice>{state.error}</Notice>}
      </View>}
      </Details>
      </>}
    </SettingsPage> : null}
    {startup?.status === 'Starting' && api && client && state.machineId && <MachineProgress phase={startup.phase} />}
    {place !== 'account' && place !== 'settings' && (!api || !client || !state.machineId) ? waiting?.(place, state.error) : null}
    {api && client && !!state.machineId && <>
      {place === 'home' && !isHome && client ? <Home state={state} pendingAgents={pendingAgents}
      retry={() => {void client.connect()}} open={() => {void showSession(client.openHome())}} />
      : place === 'resources' && api && client ? <Resources api={api} state={state} environment={environment} tab={resourceTab} navigate={showResources}
        componentViews={components.value?.activation.views ?? []} surfaces={surfaces.value?.items ?? []} pending={surfaces.value?.pending ?? []}
        services={services.value?.items ?? []} schedules={schedules.value?.items ?? []} schedulesConnected={schedules.connected}
        error={schedules.value?.error || schedules.error || viewState.error || ''}
        openSession={id => {void showSession(client.selectSession(id))}} openComponent={view => {setSelectedComponent(componentViewReference(view)); setPlace('component')}}
        openSurface={view => {setSelectedOffer(undefined); setSurface({surface: view.surface, revision: view.revision}); setPlace('surface')}} openService={showService}
        openAgents={showAgents} />
      : place === 'agents' && api && client ? <Agents api={api} environment={environment} state={state} pendingAgents={pendingAgents} initialAgent={managedAgent} offers={surfaces.value?.offers ?? []} renderOffer={offerButton}
        services={services.value?.items ?? []} openService={showService}
        open={id => showSession(client.select(id))} launch={id => {void showSession(client.launch(id))}}
        remove={id => client.removeAgent(id)} refresh={() => client.refreshAgents()}
        {...(reopen ? {apply: async (id?: string) => {
          if (!state.machineId || state.generation === undefined) throw new Error('Machine identity is unavailable')
          await reopen(id === undefined ? undefined : {kind: 'agent', id, machineId: state.machineId, generation: state.generation})
        }} : {})}
        configure={configure} /> : null}
    <RetainedWork key={`${state.machineId}/${state.generation}`} selected={selectedWork} opened={[...opened.map(item => item.id), ...(state.home?.agentId ? ['home'] : [])]} />
    </>}
    </ApplicationShell>
  </View>
}
