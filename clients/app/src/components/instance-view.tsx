import {PanelHeader} from '../ui/panel-header.tsx'
import {Notice} from '../ui/notice.tsx'
import type {MenuAction} from '../ui/contracts.ts'
import {useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react'
import {ActivityIndicator, ScrollView, Text, View} from 'react-native'
import type {Api, ConversationUpdate} from '../../../shared/api.ts'
import type {Destination} from '../../../shared/destination.ts'
import {readSurface, type SurfaceReference} from '../../../../machine/ui/content.ts'
import {Surface, type InterfaceOffer} from './surface.tsx'
import {Button} from '../ui/button.tsx'
import {useTheme} from '../ui/theme.tsx'
import {Client, selectedAgent, type Snapshot} from '../client.ts'
import type {Conversation} from '../conversation.ts'
import type {Environment} from '../platform/contracts.ts'
import {WorkArea} from './work-area.tsx'
import {Activity} from './activity.tsx'
import {ComponentViewPane} from './component-settings.tsx'
import {WorkspacePane, useHeldWorkspace, type PaneView} from './workspace-pane.tsx'
import {SelectionComment} from '../platform/selection-comment'
import type {InstalledComponentView} from '../../../../machine/ui/components.ts'
import {readInterfaceOffers} from '../../../../server/presentation.ts'
import {record} from '../../../../server/protocol.ts'
import {AttachmentViewer, type MediaPart} from './attachments.tsx'
import {ServiceContent, type ServiceView} from './service.tsx'
import {Details, displayName} from '../ui/collection.tsx'
import {useWindowTitle} from './window-frame.tsx'
import {FocusRegion} from '../platform/focus-region'
import {Dialog} from '../platform/dialog'
import {serviceHasView, Views, type InterfaceChoice, type InterfaceView} from '../views.ts'
import {ConversationFeed} from './conversation-feed.tsx'
import {SessionSettings} from './conversation-settings.tsx'
import {componentViewReference, componentViewUnavailable, offerReference, offerUnavailable, resolveComponentView, resolveOffer, serviceUnavailable,
  type ComponentViewReference} from '../presentation.ts'
import {formats} from '../platform/site-support'
import {openExternalLink} from '../platform/external-link'
import {LinkDestinations, serviceAt, type LinkResolver} from '../links.ts'
import {WindowInset, useWindowInset} from '../ui/window-inset.tsx'

// An explicit offer opening publishes and mounts through the existing owner UI
// resource. Launcher and instance presentation use exactly this operation.
export function OfferView({api, offer, identity}: {api:Api; offer:InterfaceOffer | undefined; identity():string}) {
  const {color}=useTheme()
  const [source,setSource]=useState<SurfaceReference>()
  const [error,setError]=useState('')
  const [attempt,setAttempt]=useState(0)
  const open=useCallback(()=>true,[])
  const unavailable = offer ? offerUnavailable(offer, formats, api.sameHost) : 'The selected interface is no longer available.'
  useEffect(()=>{
    const controller=new AbortController()
    setSource(undefined);setError('')
    if(!offer || unavailable)return
    void api.resource('ui',controller.signal,{operation:'launch',root:offer.root,name:offer.name,requestId:'launcher',
      ...(offer.instanceId?{instanceId:offer.instanceId}:{})}).then(value=>{
        if(!controller.signal.aborted)setSource(readSurface(value))
      }).catch(error=>{if(!controller.signal.aborted)setError(error instanceof Error?error.message:'Could not open interface')})
    return()=>controller.abort()
  },[api,offer?.root,offer?.name,offer?.instanceId,offer?.format,offer?.target,unavailable,attempt])
  if(unavailable)return <View style={{padding:20,gap:12}}>
    {!!offer?.fallback && <Text selectable style={{color:color.secondary}}>{offer.fallback}</Text>}
    <Text accessibilityRole="alert" style={{color:color.secondary}}>This interface is unavailable with the current setup.</Text>
    <Details><Text selectable style={{color:color.secondary}}>{unavailable}</Text></Details></View>
  if(error)return <View style={{padding:20,gap:12}}><Notice>{error}</Notice>
    <Button label="Retry interface launch" onPress={()=>setAttempt(value=>value+1)} /></View>
  return source?<Surface key={`${source.surface}/${source.revision}`} api={api} source={source} identity={identity} autoOpen={open} viewport />
    :<ActivityIndicator accessibilityLabel="Opening interface" color={color.accent} />
}

// Presentation is resolved from the exact retained instance, independently of
// installation membership and of which client or Tool created the execution.
// Opening a view never starts replacement work or attaches undeclared authority.
type Panel = {type: 'activity' | 'interface'}
  | {type: 'agent'; id: string; kind?: 'instance' | 'execution'}
  | {type: 'component'; view: ComponentViewReference}
  | {type: 'attachment'; parts: readonly MediaPart[]; index: number; dock: boolean}
  | {type: 'surface'; source: SurfaceReference; title: string}

async function openInstanceWindow(environment: Environment, target: Destination): Promise<string | undefined> {
  try {
    const result = await environment.presentation.open(target, 'independent')
    if (result.status === 'failed') return result.message
    if (result.status === 'interaction-required') return 'Allow this browser to open a new window, then try again.'
    if (result.status === 'unsupported') return 'Independent windows are unavailable in this client.'
  } catch (error) {return error instanceof Error ? error.message : 'Could not open the agent window'}
}

export function OpenInstanceWindow({environment, target, label = 'Open in new window', compact = false, onPresented}: {
  environment: Environment; target: Destination; label?: string; compact?: boolean; onPresented?(): void
}) {
  const {color} = useTheme()
  const [error, setError] = useState('')
  if (!environment.presentation.placements.includes('independent')) return null
  return <View><Button label={label} icon="open-outline" compact={compact} onPress={() => {
    setError('')
    void openInstanceWindow(environment, target).then(error => {if (error) setError(error); else onPresented?.()})
  }} />{error && <Text accessibilityRole="alert" style={{color: color.danger, maxWidth: 320}}>{error}</Text>}</View>
}

export function AgentWorkspace({api, state, feed, active=true, focused=true, environment, views, services, componentViews, close, newConversation, manage, manageAgent, openAgent, focus}: {
  api: Api; state: Snapshot; feed: Conversation | undefined; active?: boolean; environment: Environment; views: Views; close?: () => void;
  services: readonly ServiceView[]; componentViews: readonly InstalledComponentView[];
  newConversation?: (() => void) | undefined; manage?: (() => void) | undefined
  openAgent?: ((id: string, kind?: 'instance' | 'execution') => void) | undefined
  focus?: (() => void) | undefined
  focused?: boolean
  manageAgent?: ((id: string) => void) | undefined
}) {
  const {color}=useTheme(), under = useWindowInset()
  const {instanceId} = state
  const agent = selectedAgent(state)
  const conversation = agent?.conversation ?? false
  const ui = !state.work && (state.resources?.includes('ui') ?? false)
  const [offers,setOffers]=useState<readonly InterfaceOffer[]>()
  const [choice,setChoice]=useState<InterfaceChoice>()
  const viewState = useSyncExternalStore(views.subscribe, views.snapshot)
  const savedView = useRef<InterfaceView | undefined>(undefined)
  const [restored, setRestored] = useState(false)
  const selected = choice?.kind === 'offer' ? resolveOffer(offers ?? [], choice.reference) : undefined
  const selectedService = choice?.kind === 'service' ? choice.id : undefined
  const attached = services.filter(service => service.instanceId === instanceId && serviceHasView(service))
  // A link may show a machine site that no conversation owns; the panel shows
  // whichever service was chosen, attached ones open by themselves.
  const service = services.find(service => service.id === selectedService)
  const seenServices = useRef(new Set<string>()), finishedSite = useRef<string | undefined>(undefined)
  const [error,setError]=useState('')
  const [attempt,setAttempt]=useState(0)
  const [panel,setPanel]=useState<Panel>()
  // The project panel shows the workspace as Code and the result as Preview.
  const [tab, setTab] = useState<'code' | 'preview'>()
  const [panelFocused, setPanelFocused] = useState(false)
  useEffect(() => {if (!active || panel?.type !== 'agent') setPanelFocused(false)}, [active, panel?.type])
  useEffect(() => {
    if (!viewState.ready || restored) return
    savedView.current = instanceId ? viewState.interfaces?.[instanceId] : undefined
    setChoice(savedView.current?.choice)
    if (!openAgent && savedView.current?.companion) {
      api.log.scope('client').emit('info', 'client.panel', {reason: 'restore'})
      setPanel({type: 'agent', id: savedView.current.companion,kind:savedView.current.companionKind??'instance'})
    }
    else if (conversation && savedView.current?.open) setPanel({type: 'interface'})
    setRestored(true)
  }, [viewState.ready, restored, instanceId, conversation])
  useEffect(() => {
    if (!restored || !instanceId) return
    void views.interface(instanceId, {open: panel?.type === 'interface', ...(choice === undefined ? {} : {choice}),
      ...(panel?.type === 'agent' ? {companion: panel.id,...(panel.kind==='execution'?{companionKind:'execution' as const}:{})} : {})})
  }, [views, instanceId, restored, choice, panel])
  const component = panel?.type === 'component' ? resolveComponentView(componentViews, panel.view) : undefined
  const [presentationError,setPresentationError]=useState('')
  const [update, setUpdate] = useState<ConversationUpdate>()
  const [updating, setUpdating] = useState(false)
  const installed = state.agents?.find(item => item.id === state.instances?.find(item => item.id === instanceId)?.agentId)
  const updateConnections = async (proposal?: ConversationUpdate) => {
    if (!instanceId || !state.executionId || !installed?.selection?.preparation || updating) return
    setUpdating(true); setPresentationError('')
    try {
      const signal = AbortSignal.timeout(30000)
      if (proposal) {await api.applyConversationUpdate(proposal, signal); setUpdate(undefined)}
      else {setUpdate(await api.reviewConversationUpdate(instanceId, state.executionId, installed.selection.preparation, signal))}
    } catch (error) {setUpdate(undefined); setPresentationError(error instanceof Error ? error.message : 'Conversation update failed')}
    finally {setUpdating(false)}
  }
  const target: Destination | undefined = instanceId && state.machineId && state.generation !== undefined
    ? {kind: state.work?'execution':'instance', id: instanceId, machineId: state.machineId, generation: state.generation} : undefined
  const share = () => {
    if (target) void environment.presentation.share(target).catch(error => setPresentationError(error instanceof Error ? error.message : 'Could not share the agent link'))
  }
  const shortcut = () => {
    if (target) void environment.presentation.shortcut?.(target).then(result => {
      if (result.status === 'failed') setPresentationError(result.message)
      else if (result.status === 'unsupported') setPresentationError('Agent shortcuts are unavailable in this client.')
    }).catch(error => setPresentationError(error instanceof Error ? error.message : 'Could not save the shortcut'))
  }
  const browserViews = componentViews.filter(view => view.available && view.profile === 'browser')
  const browser = browserViews.length === 1 ? browserViews[0] : undefined
  const workspace = conversation ? componentViews.find(view => view.available && view.profile === 'workspace-v1') : undefined
  const code = useHeldWorkspace(api, workspace)
  // The side panel does not follow the agent around the browser while it
  // works: a builder tests half-made pages and throwaway copies, which showed
  // the person broken pages and their failing requests. The browser stays in
  // the agent menu; the finished site opens by itself.
  useEffect(()=>{setError(''); if(!instanceId||!ui)setOffers([])},[api,instanceId,ui,attempt])
  // A declared interface waits for the person to open it: on arrival a
  // conversation has nothing for it to show, so it never opens by itself.
  // Offers belong to the instance and its installed agent, not to the
  // conversation's events: read once for those, an answer no longer wanted is
  // ignored rather than its request cancelled. Reading them on every event
  // sent bursts of requests and cancelled some mid-flight.
  const preparation = installed?.selection?.preparation
  useEffect(()=>{
    if(!instanceId||!ui||!restored||!active)return
    let current=true
    void api.resource('ui',AbortSignal.timeout(15000),{operation:'offers',instanceId}).then(value=>{
      if(!current)return
      const items=readInterfaceOffers(record(value, 'instance offers').items)
      setOffers(items);setError('')
      const usable=items.filter(offer=>!offerUnavailable(offer,formats,api.sameHost))
      setChoice(choice => choice !== undefined ? choice : usable.length===1 ? {kind:'offer',reference:offerReference(usable[0]!)} : undefined)
    },error=>{if(current)setError(error instanceof Error?error.message:'Instance interfaces unavailable')})
    return()=>{current=false}
  },[api,instanceId,ui,attempt,restored,active,preparation])
  useEffect(() => {
    if (!restored) return
    // A conversation's site counts once it can be shown, not while it starts.
    const usable = attached.filter(service => !serviceUnavailable(service, api.sameHost, !!api.connection.hosted))
    const fresh = usable.filter(service => !seenServices.current.has(service.id))
    usable.forEach(service => seenServices.current.add(service.id))
    if (!fresh.length) return
    if (state.execution?.status !== 'running') {
      // Sites that were there before follow the person's saved layout.
      if (choice === undefined && !offers?.length && usable.length === 1) setChoice({kind: 'service', id: usable[0]!.id})
      if (conversation && !openAgent && savedView.current === undefined) setPanel(current => current ?? {type: 'interface'})
      return
    }
    // A site that becomes ready while the conversation works is the result of
    // that work. It is chosen now and shown once the work is done: until then
    // its files may still be arriving.
    setChoice({kind: 'service', id: fresh.at(-1)!.id})
    finishedSite.current = fresh.at(-1)!.id
  }, [services, instanceId, offers, choice, conversation, api, restored, state.execution?.status])
  useEffect(() => {
    if (state.execution?.status === 'running' || !finishedSite.current) return
    finishedSite.current = undefined
    // The result takes the side panel from views of the work itself.
    setTab('preview')
    if (conversation && !openAgent) setPanel(current => !current || current.type === 'activity' || current.type === 'component' && !!browser
      && current.view.owner === browser.owner && current.view.id === browser.id ? {type: 'interface'} : current)
  }, [state.execution?.status])
  const interfaceCount = (offers?.length ?? 0) + attached.length
  const interfaceTitle = selected?.title ?? (choice?.kind === 'service' ? service?.name : undefined)
    ?? (interfaceCount === 1 ? offers?.[0]?.title ?? attached[0]?.name : undefined) ?? 'Interface'
  const previewable = !!interfaceCount || !!choice || !!error
  // An explicit choice holds while sites come and go during work.
  const shown = code && (!previewable || tab === 'code') ? 'code' : 'preview'
  const openProject = (next: 'code' | 'preview' = previewable ? 'preview' : 'code') => {setTab(next); setPanel({type: 'interface'})}
  const toggleProject = () => panel?.type === 'interface' ? setPanel(undefined) : openProject()
  // A site served on this computer also opens in the person's own browser.
  const siteUrl = choice?.kind === 'service' && api.sameHost ? service?.observation?.url || undefined : undefined
  const outcome = state.execution?.outcome
  const failure = !!outcome && outcome.status !== 'completed' && outcome.status !== 'cancelled'
  const responseStatus = outcome ? {completed:'Response completed',cancelled:'Response stopped',failed:'Response failed',deadline:'Time limit reached',unknown:'Response interrupted'}[outcome.status] : undefined
  const status = state.status === 'connected' || state.status === 'connecting' && state.execution
    ? state.execution?.status === 'running' ? 'Running' : failure ? responseStatus
      : agent && !agent.available ? 'History' : conversation ? 'Conversation' : 'Ready'
    : state.status === 'offline' && !state.error ? 'Reconnecting…' : state.status
  // A conversation tells what it is doing in its own progress account; the
  // header names only states the person must notice.
  const headerStatus = status === 'Conversation' || status === 'Ready' || conversation && status === 'Running' ? undefined : status
  const closePanel = () => setPanel(undefined)
  const openSite: LinkResolver = href => {
    const site = serviceAt(services, href)
    return site && {title: site.name, open: () => {setChoice({kind: 'service', id: site.id}); openProject('preview')}}
  }
  // A look beside the conversation pins nothing: the taskbar holds what the
  // person opened as its own view.
  const showAgent = openAgent ?? ((id: string,kind:'instance'|'execution'='instance') => {
    api.log.scope('client').emit('info', 'client.panel', {reason: 'open'})
    setPanel({type: 'agent', id,kind})})
  const openAttachment = (parts: readonly MediaPart[], index: number) => setPanel({type: 'attachment', parts, index, dock: false})
  const presentSurface = useCallback(() => true, [])
  const interfaceContent = choice?.kind === 'service' ? service ? <ServiceContent service={service} api={api} />
    : <Text accessibilityRole="alert" style={{padding:20,color:color.secondary}}>The selected service interface is no longer available.</Text> : error && !offers ? <View style={{padding:24,gap:12}}>
    <Notice>{error}</Notice>
    <Button label="Retry instance interfaces" onPress={()=>setAttempt(value=>value+1)} />
  </View> : !offers ? <ActivityIndicator accessibilityLabel="Loading instance interfaces" color={color.accent} />
    : choice?.kind === 'offer' ? <OfferView key={JSON.stringify(choice.reference)} api={api} offer={selected} identity={environment.identity} />
      : <ScrollView style={{flex:1}} contentContainerStyle={{padding:16,gap:8}}>
        {offers.map(offer => {const reason=offerUnavailable(offer,formats,api.sameHost);return <View key={JSON.stringify(offerReference(offer))}>
          <Button label={offer.title} disabled={!!reason} onPress={()=>setChoice({kind:'offer',reference:offerReference(offer)})} />
          {!!reason && <Text style={{color:color.secondary}}>{reason}</Text>}</View>})}
        {attached.map(service => <Button key={service.id} label={service.name} onPress={()=>setChoice({kind:'service',id:service.id})} />)}
      </ScrollView>
  // The project panel is one workspace of tabs: the result beside the open files.
  const preview: PaneView | undefined = previewable ? {content: interfaceContent,
    tab: {id: 'preview', title: interfaceTitle, icon: choice?.kind === 'service' ? 'globe-outline' : 'albums-outline'}} : undefined
  const projectActions = <>
    {shown === 'preview' && siteUrl && <Button label="Open in browser" icon="open-outline" compact
      onPress={() => {void Promise.resolve(openExternalLink(siteUrl)).catch(error => setPresentationError(error instanceof Error ? error.message : 'Could not open the site'))}} />}
    <Button label="Close side panel" icon="close" compact onPress={closePanel} />
  </>
  const viewer = panel?.type === 'attachment' ? <AttachmentViewer {...panel} environment={environment} api={api} close={closePanel}
    onIndex={index=>setPanel({...panel,index})} onDock={()=>setPanel({...panel,dock:!panel.dock})} /> : undefined
  const auxiliary = panel && (panel.type !== 'attachment' || panel.dock) ? (resizing:boolean) =>
    panel.type === 'agent' && state.machineId && state.generation !== undefined ? <AgentPane key={panel.id} api={api} environment={environment}
      destination={{kind: panel.kind??'instance', id: panel.id, machineId: state.machineId, generation: state.generation}}
      services={services} componentViews={componentViews} close={closePanel} openAgent={showAgent}
      active={active} focused={panelFocused} focus={() => {focus?.(); setPanelFocused(true)}} manageAgent={manageAgent} />
    : panel.type === 'component' ? component ? <ComponentViewPane api={api} view={component} environment={environment} resizing={resizing} close={closePanel} />
      : <View style={{flex: 1}}><PanelHeader title="Component interface" close={closePanel} />
        <Text accessibilityRole="alert" style={{padding:20,color:color.secondary}}>The selected component interface is no longer available.</Text></View>
      : panel.type === 'activity' ? <Activity api={api} executionId={state.executionId} instanceId={state.work ? undefined : instanceId} close={closePanel}
        output={!conversation && state.execution?.port?.output ? {cursor: state.execution.portCursor, environment,
          onOpen: (parts, index) => setPanel({type: 'attachment', parts, index, dock: false})} : undefined} />
        : panel.type === 'interface' ? <WorkspacePane api={api} view={code} storage={environment.storage} views={preview ? [preview] : []}
          shown={shown === 'preview' ? 'preview' : undefined} show={id => setTab(id === 'preview' ? 'preview' : 'code')} actions={projectActions} />
        : panel.type === 'surface' ? <View style={{flex: 1, minHeight: 0}}>
          <PanelHeader title={panel.title} close={closePanel} />
          <Surface key={`${panel.source.surface}/${panel.source.revision}`} api={api} source={panel.source} identity={environment.identity} autoOpen={presentSurface} viewport onOpen={openAttachment} />
        </View> : viewer : undefined
  // The conversation's own settings live in its menu, not beside the composer.
  const settings = useSyncExternalStore(feed?.subscribe ?? unsubscribed, () => feed?.snapshot().settings)
  const [sessionSettings, setSessionSettings] = useState(false)
  const menu: MenuAction[][] = [
    [
      ...(newConversation && !state.work ? [{label: 'New conversation', icon: 'add-outline' as const,
        disabled: !!state.selecting || !!state.launching || state.status !== 'connected', onPress: newConversation}] : []),
      {label: 'Activity', icon: 'pulse-outline', selected: panel?.type === 'activity', onPress: () => setPanel(panel?.type === 'activity' ? undefined : {type: 'activity'})},
      ...(conversation && previewable ? [{label: 'Interface', icon: 'albums-outline' as const,
        selected: panel?.type === 'interface' && shown === 'preview', onPress: () => panel?.type === 'interface' && shown === 'preview' ? setPanel(undefined) : openProject('preview')}] : []),
      ...(choice && (interfaceCount > 1 || choice.kind==='offer' && !selected || choice.kind==='service' && !service) ? [{label: 'Choose interface', icon: 'list-outline' as const,
        onPress: () => {setChoice(null); if (conversation) openProject('preview')}}] : []),
    ],
    componentViews.filter(view => view !== workspace || code).map(view => ({label: view.title, icon: view === browser ? 'globe-outline' as const : view === code ? 'code-slash-outline' as const : 'cube-outline' as const,
      disabled: !!componentViewUnavailable(view), onPress: () => view === code ? openProject('code') : setPanel({type: 'component', view:componentViewReference(view)})})),
    target ? [
      ...(!environment.presentation.dedicated && environment.presentation.placements.includes('independent') ? [{label: 'Open in new window', icon: 'open-outline' as const,
        onPress: () => {void openInstanceWindow(environment, target).then(error => {if (error) setPresentationError(error)})}}] : []),
      ...(environment.presentation.showFiles ? [{label: 'Show files', icon: 'folder-open-outline' as const,
        onPress: () => {void environment.presentation.showFiles!().catch(error => setPresentationError(error instanceof Error ? error.message : 'The files could not be shown'))}}] : []),
      {label: 'Share agent link', icon: 'share-outline', onPress: share},
      ...(environment.presentation.shortcut ? [{label: 'Save agent shortcut', icon: 'download-outline' as const, onPress: shortcut}] : []),
    ] : [],
    [
      ...(feed && settings?.options.length ? [{label: 'Session settings', icon: 'options-outline' as const, onPress: () => setSessionSettings(true)}] : []),
      ...(manage && !state.work ? [{label: 'Agent settings', icon: 'options-outline' as const, onPress: manage}] : []),
      ...(installed?.available && state.execution?.outcome ? [{label: updating ? 'Checking connections…' : 'Update conversation connections', icon: 'refresh-outline' as const,
        disabled: updating || state.status !== 'connected', onPress: () => {void updateConnections()}}] : []),
      ...(close ? [{label: 'Close agent', icon: 'close-outline' as const, onPress: close}] : []),
    ],
  ]
  // The taskbar already shows the agent's icon and name; the window names it
  // once, and its options open from that name.
  useWindowTitle({title: agent ? displayName(agent) : 'Berry', status: headerStatus, problem: failure,
    // An entry names what it opens and appears only while it has something to show.
    actions: conversation && (previewable || code) ? <Button label={previewable ? interfaceTitle : code!.title} icon={previewable ? 'albums-outline' : 'code-slash-outline'}
      selected={panel?.type === 'interface'} onPress={toggleProject} /> : undefined,
    menu: {label: 'Agent menu', title: 'Agent options', groups: menu}}, active && focused && !(panelFocused && panel?.type === 'agent'))
  // A comment on something selected here, in the conversation or its dock, is sent to this conversation.
  return <View testID="agent-workspace" {...{dataSet: {instanceId}}} style={{flex: 1, minWidth: 0, minHeight: 0}}>
    <SelectionComment conversation={state.work && !state.work.acceptsInput ? undefined : feed}>
    <WorkArea title="" header={false} storage={environment.storage} wide={panel?.type==='interface'||panel?.type==='component'} auxiliary={auxiliary}>
    <LinkDestinations.Provider value={openSite}>
    <FocusRegion focus={() => {focus?.(); setPanelFocused(false)}}>
    {update && <Dialog title="Update conversation connections" close={() => {if (!updating) setUpdate(undefined)}}>
      <Text style={{color: color.ink, lineHeight: 22}}>Use this agent's selected connections in the same conversation. Your messages and saved data stay. Instructions and permissions must match. Nothing runs until you send a message.</Text>
      <Button label={updating ? 'Updating…' : 'Use selected connections'} primary disabled={updating} onPress={() => {void updateConnections(update)}} />
    </Dialog>}
    {sessionSettings && feed && <SessionSettings conversation={feed} close={() => setSessionSettings(false)} />}
    {!!presentationError && <Text accessibilityRole="alert" style={{color:color.danger,padding:12}}>{presentationError}</Text>}
    {!!viewState.error && <Text accessibilityRole="alert" style={{color:color.danger,padding:12}}>{viewState.error}</Text>}
    {state.work && !state.work.acceptsInput && <Text style={{color:color.secondary,padding:12}}>This work is observed here. Send changes to its coordinating agent.</Text>}
    {/* Hosted interface documents survive navigation. The feed's measurements
        belong to the active Conversation; a later visit can supply a new one
        with the same instance and history range. Never reuse its old list. */}
    {!state.work && !conversation && (offers === undefined || !!interfaceCount || !!choice || !!error) ? interfaceContent
      // The conversation runs under the window bar unless a notice already stands below it.
      : feed ? active ? <WindowInset.Provider value={presentationError || viewState.error || state.work && !state.work.acceptsInput ? 0 : under}>
        <ConversationFeed conversation={feed} api={api} environment={environment}
        readOnly={!!state.work && !state.work.acceptsInput}
        onOpen={openAttachment} onPresent={(source, title) => setPanel({type: 'surface', source, title})}
        onInstance={showAgent} newConversation={newConversation} manage={manage}
        sender={id => {const item = state.instances?.find(item => item.id === id); return item && displayName(item)}} /></WindowInset.Provider> : null
        : <Activity api={api} executionId={state.executionId} instanceId={state.work ? undefined : instanceId} output={state.execution?.port?.output
          ? {cursor: state.execution.portCursor, environment, onOpen: openAttachment} : undefined} />}
    {panel?.type==='attachment' && !panel.dock && viewer}
    </FocusRegion>
    </LinkDestinations.Provider>
  </WorkArea>
    </SelectionComment>
  </View>
}

const unsubscribed = () => () => {}

// A dock has its own presentation/draft lifetime over the same exact instance.
// The existing Client verifies the destination; opening and closing only read.
function AgentPane({api, environment, destination, services, componentViews, close, openAgent, active, focused, focus, manageAgent}: {
  api: Api; environment: Environment; destination: Destination; services: readonly ServiceView[];
  componentViews: readonly InstalledComponentView[]; close(): void; openAgent(id: string,kind?:'instance'|'execution'): void
  active: boolean; focused: boolean; focus(): void
  manageAgent: ((id: string) => void) | undefined
}) {
  const viewId = `${environment.presentation.viewId.slice(0, 120)}:dock`
  const client = useMemo(() => new Client(api, environment.storage, environment.identity, viewId, destination),
    [api, environment, viewId, destination.machineId, destination.generation, destination.id,destination.kind])
  const views = useMemo(() => new Views(environment.storage, `${destination.machineId}/${destination.generation}/${viewId}/closed-views`, api.url),
    [api, environment, destination.machineId, destination.generation, viewId])
  useEffect(() => {void client.connect(); void views.load(); return () => client.close()}, [client, views])
  const state = useSyncExternalStore(client.subscribe, client.snapshot)
  const {color} = useTheme()
  const agent = selectedAgent(state)
  return <View style={{flex: 1, minHeight: 0}}><PanelHeader title={agent ? displayName(agent) : ''} close={close} />
  {!state.instanceId ? <WorkArea title="" header={false}>
    {state.error ? <View style={{padding: 16, gap: 12}}><Notice>{state.error}</Notice>
      <Button label="Reconnect agent workspace" onPress={() => {void client.connect()}} /></View>
      : <ActivityIndicator accessibilityLabel="Opening agent workspace" color={color.accent} />}
  </WorkArea> : <AgentWorkspace api={api} state={state} feed={client.conversation} environment={environment} views={views}
    manage={manageAgent && state.agentId && state.agents?.some(agent => agent.id === state.agentId) ? () => manageAgent(state.agentId!) : undefined}
    services={services} componentViews={componentViews} close={close} openAgent={openAgent} active={active} focused={focused} focus={focus} />}
  </View>
}
