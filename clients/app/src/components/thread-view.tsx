import {PanelHeader} from '../ui/panel-header.tsx'
import {Notice} from '../ui/notice.tsx'
import type {BarControl, MenuAction} from '../ui/contracts.ts'
import {useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react'
import {ActivityIndicator, ScrollView, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type {Api} from '../../../shared/api.ts'
import type {Destination} from '../../../../machine/ports/destination.ts'
import {readSurface, type SurfaceReference} from '../../../../machine/ui/content.ts'
import {Surface, type InterfaceOffer} from './surface.tsx'
import {Button} from '../ui/button.tsx'
import {useStyle} from '../ui/style.tsx'
import {Client, findThread, selectedAgent, selectedThread, type Snapshot} from '../client.ts'
import type {Conversation} from '../conversation.ts'
import type {Environment} from '../platform/contracts.ts'
import {WorkArea} from './work-area.tsx'
import {Activity} from './activity.tsx'
import {cloudRefusal} from '../activity.ts'
import {WorkspacePane, useHeldWorkspace, type PaneView} from './workspace-pane.tsx'
import {SelectionComment} from '../platform/selection-comment'
import type {InstalledComponentView} from '../../../../machine/ui/components.ts'
import {readInterfaceOffers} from '../../../../server/presentation.ts'
import {record} from '../../../../server/protocol.ts'
import {AttachmentViewer, type MediaPart} from './attachments.tsx'
import {ServiceContent, type ServiceView} from './service.tsx'
import {Details, displayName} from '../ui/collection.tsx'
import {WindowPane, useWindowTitle} from './window-frame.tsx'
import {AgentIcon} from './agent-icon.tsx'
import {OpenedReferences} from '../ui-appearance.ts'
import type {OpenedReference} from '../ui-reference.ts'
import {serviceHasView, Views, viewScope, type InterfaceChoice, type InterfaceView} from '../views.ts'
import {ConversationFeed} from './conversation-feed.tsx'
import {SessionSettings} from './conversation-settings.tsx'
import {Dialog} from '../platform/dialog.tsx'
import {executionStatus, offerReference, offerUnavailable, resolveOffer, serviceUnavailable, threadStatus} from '../presentation.ts'
import {formats} from '../platform/site-support'
import {openExternalLink} from '../platform/external-link'
import {LinkDestinations, serviceAt, servedFile, type LinkResolver} from '../links.ts'
import {workspaceFile} from '../annotation.ts'
import {WindowInset, useWindowInset} from '../ui/window-inset.tsx'

// An explicit offer opening publishes and mounts through the existing owner UI
// resource. Launcher and session presentation use exactly this operation.
export function OfferView({api, offer, identity}: {api:Api; offer:InterfaceOffer | undefined; identity():string}) {
  const {color, scaled}=useStyle()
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
      ...(offer.sessionId?{sessionId:offer.sessionId}:{})}).then(value=>{
        if(!controller.signal.aborted)setSource(readSurface(value))
      }).catch(error=>{if(!controller.signal.aborted)setError(error instanceof Error?error.message:'Could not open interface')})
    return()=>controller.abort()
  },[api,offer?.root,offer?.name,offer?.sessionId,offer?.format,offer?.target,unavailable,attempt])
  if(unavailable)return <View style={{padding:scaled(20),gap:scaled(12)}}>
    {!!offer?.fallback && <Text selectable style={{color:color.secondary}}>{offer.fallback}</Text>}
    <Text accessibilityRole="alert" style={{color:color.secondary}}>This interface is unavailable with the current setup.</Text>
    <Details><Text selectable style={{color:color.secondary}}>{unavailable}</Text></Details></View>
  if(error)return <View style={{padding:scaled(20),gap:scaled(12)}}><Notice>{error}</Notice>
    <Button label="Retry interface launch" onPress={()=>setAttempt(value=>value+1)} /></View>
  return source?<Surface key={`${source.surface}/${source.revision}`} api={api} source={source} identity={identity} autoOpen={open} viewport />
    :<ActivityIndicator accessibilityLabel="Opening interface" color={color.accent} />
}

// Presentation is resolved from the exact retained session, independently of
// installation membership and of which client or Tool created the execution.
// Opening a view never starts replacement work or attaches undeclared authority.
// A thread opened from a card in a thread is shown in its place; the pane goes
// back along the threads it opened, the first one being the conversation's own.
type Panel = {type: 'activity' | 'interface'}
  | {type: 'agent'; threads: readonly OpenedReference[]}
  | {type: 'attachment'; parts: readonly MediaPart[]; index: number; dock: boolean}
  | {type: 'surface'; source: SurfaceReference; title: string}

async function openThreadWindow(environment: Environment, target: Destination): Promise<string | undefined> {
  try {
    const result = await environment.presentation.open(target, 'independent')
    if (result.status === 'failed') return result.message
    if (result.status === 'interaction-required') return 'Allow this browser to open a new window, then try again.'
    if (result.status === 'unsupported') return 'Independent windows are unavailable in this client.'
  } catch (error) {return error instanceof Error ? error.message : 'Could not open the agent window'}
}

export function OpenThreadWindow({environment, target, label = 'Open in new window', compact = false, onPresented}: {
  environment: Environment; target: Destination; label?: string; compact?: boolean; onPresented?(): void
}) {
  const {color, scaled} = useStyle()
  const [error, setError] = useState('')
  if (!environment.presentation.placements.includes('independent')) return null
  return <View><Button label={label} icon="external" compact={compact} onPress={() => {
    setError('')
    void openThreadWindow(environment, target).then(error => {if (error) setError(error); else onPresented?.()})
  }} />{error && <Text accessibilityRole="alert" style={{color: color.danger, maxWidth: scaled(320)}}>{error}</Text>}</View>
}

// A thread's workspace: the conversation of a session in the main view, and of
// any thread, or the activity of technical work, beside it in the dock.
export function AgentWorkspace({api, state, feed, active=true, environment, views, services, componentViews, close, pane, newConversation, manage, manageAgent, onReference}: {
  api: Api; state: Snapshot; feed: Conversation | undefined; active?: boolean; environment: Environment; views: Views; close?: () => void;
  // A thread beside a conversation: its panel closes, while stopping the
  // thread itself is a separate action the person confirms.
  pane?: Readonly<{close(): void; stop(): void}> | undefined
  services: readonly ServiceView[]; componentViews: readonly InstalledComponentView[];
  newConversation?: (() => void) | undefined; manage?: (() => void) | undefined
  onReference?: ((reference: OpenedReference) => void) | undefined
  manageAgent?: ((id: string) => void) | undefined
}) {
  const {color, scaled}=useStyle(), under = useWindowInset()
  const {threadId} = state
  const agent = selectedAgent(state), thread = selectedThread(state)
  // Interfaces and sites belong to the session the thread is part of.
  const sessionId = thread?.sessionId
  const conversation = agent?.conversation ?? false
  const ui = !state.work && (state.resources?.includes('ui') ?? false)
  const [offers,setOffers]=useState<readonly InterfaceOffer[]>()
  const [choice,setChoice]=useState<InterfaceChoice>()
  const viewState = useSyncExternalStore(views.subscribe, views.snapshot)
  const savedView = useRef<InterfaceView | undefined>(undefined)
  const [restored, setRestored] = useState(false)
  const selected = choice?.kind === 'offer' ? resolveOffer(offers ?? [], choice.reference) : undefined
  const selectedService = choice?.kind === 'service' ? choice.id : undefined
  const attached = services.filter(service => service.sessionId === sessionId && serviceHasView(service))
  // A link may show a machine site that no conversation owns; the panel shows
  // whichever service was chosen, attached ones open by themselves.
  const service = services.find(service => service.id === selectedService)
  const seenServices = useRef(new Set<string>()), finishedSite = useRef<string | undefined>(undefined)
  const [error,setError]=useState('')
  const [attempt,setAttempt]=useState(0)
  const [panel,setPanel]=useState<Panel>()
  // The project panel's tabs are the pane's own; the conversation only asks it
  // to show the preview, as when a finished site or a linked one opens.
  const [projectFocus, setProjectFocus] = useState<{id: 'preview'}>()
  useEffect(() => {
    if (!viewState.ready || restored) return
    savedView.current = threadId ? viewState.interfaces?.[threadId] : undefined
    setChoice(savedView.current?.choice)
    if (!onReference && savedView.current?.companion) {
      api.log.scope('client').emit('info', 'client.panel', {reason: 'restore'})
      setPanel({type: 'agent', threads: [{kind: savedView.current.companionKind ?? 'thread', id: savedView.current.companion}]})
    }
    else if (savedView.current?.activity) setPanel({type: 'activity'})
    else if (conversation && savedView.current?.open) setPanel({type: 'interface'})
    setRestored(true)
  }, [viewState.ready, restored, threadId, conversation])
  // The thread on view beside the conversation is the one a later visit shows again.
  const companion = panel?.type === 'agent' ? panel.threads.at(-1) : undefined
  useEffect(() => {
    if (!restored || !threadId) return
    void views.interface(threadId, {open: panel?.type === 'interface', ...(choice === undefined ? {} : {choice}),
      ...(companion ? {companion: companion.id, ...(companion.kind === 'execution' ? {companionKind: 'execution' as const} : {})} : {}),
      ...(panel?.type === 'activity' ? {activity: true as const} : {})})
  }, [views, threadId, restored, choice, panel?.type, companion?.id, companion?.kind])
  const [presentationError,setPresentationError]=useState('')
  const installed = state.agents?.find(item => item.id === thread?.agentId)
  const shown = state.work ? state.work.id : threadId
  const target: Destination | undefined = shown && state.machineId && state.generation !== undefined
    ? {kind: state.work ? 'execution' : 'thread', id: shown, machineId: state.machineId, generation: state.generation} : undefined
  const shortcut = () => {
    if (target) void environment.presentation.shortcut?.(target).then(result => {
      if (result.status === 'failed') setPresentationError(result.message)
      else if (result.status === 'unsupported') setPresentationError('Agent shortcuts are unavailable in this client.')
    }).catch(error => setPresentationError(error instanceof Error ? error.message : 'Could not save the shortcut'))
  }
  const workspace = conversation ? componentViews.find(view => view.available && view.profile === 'workspace-v1') : undefined
  const code = useHeldWorkspace(api, workspace)
  // What is quoted or captured here names its sources on this machine; a page a
  // process of this workspace serves comes from the workspace file at its path.
  const machine = useMemo(() => state.machineId && state.generation !== undefined ? {machineId: state.machineId, generation: state.generation} : undefined,
    [state.machineId, state.generation])
  const served = useCallback((href: string) => {
    const path = servedFile(services, href)
    return path && machine && workspace ? workspaceFile(machine, workspace.resource, path) : undefined
  }, [services, machine, workspace])
  // The side panel does not follow the agent around the browser while it
  // works: a builder tests half-made pages and throwaway copies, which showed
  // the person broken pages and their failing requests. The finished site
  // opens by itself.
  useEffect(()=>{setError(''); if(!sessionId||!ui)setOffers([])},[api,sessionId,ui,attempt])
  // A declared interface waits for the person to open it: on arrival a
  // conversation has nothing for it to show, so it never opens by itself.
  // Offers belong to the session and its installed agent, not to the
  // conversation's events: read once for those, an answer no longer wanted is
  // ignored rather than its request cancelled. Reading them on every event
  // sent bursts of requests and cancelled some mid-flight.
  const preparation = installed?.selection?.preparation
  useEffect(()=>{
    if(!sessionId||!ui||!restored||!active)return
    let current=true
    void api.resource('ui',AbortSignal.timeout(15000),{operation:'offers',sessionId}).then(value=>{
      if(!current)return
      const items=readInterfaceOffers(record(value, 'session offers').items)
      setOffers(items);setError('')
      const usable=items.filter(offer=>!offerUnavailable(offer,formats,api.sameHost))
      setChoice(choice => choice !== undefined ? choice : usable.length===1 ? {kind:'offer',reference:offerReference(usable[0]!)} : undefined)
    },error=>{if(current)setError(error instanceof Error?error.message:'Session interfaces unavailable')})
    return()=>{current=false}
  },[api,sessionId,ui,attempt,restored,active,preparation])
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
      if (conversation && !onReference && savedView.current === undefined) setPanel(current => current ?? {type: 'interface'})
      return
    }
    // A site that becomes ready while the conversation works is the result of
    // that work. It is chosen now and shown once the work is done: until then
    // its files may still be arriving.
    setChoice({kind: 'service', id: fresh.at(-1)!.id})
    finishedSite.current = fresh.at(-1)!.id
  }, [services, sessionId, offers, choice, conversation, api, restored, state.execution?.status])
  // Work in this conversation may rewrite the site it shows: when it ends, the
  // page loads again, so the person sees what was built rather than the page
  // from before the change.
  const [revision, setRevision] = useState(0), working = useRef(false)
  useEffect(() => {
    const running = state.execution?.status === 'running'
    if (working.current && !running) setRevision(value => value + 1)
    working.current = running
  }, [state.execution?.status])
  useEffect(() => {
    if (state.execution?.status === 'running' || !finishedSite.current) return
    finishedSite.current = undefined
    // The result takes the side panel from views of the work itself.
    setProjectFocus({id: 'preview'})
    if (conversation && !onReference) setPanel(current => !current || current.type === 'activity' ? {type: 'interface'} : current)
  }, [state.execution?.status])
  const interfaceCount = (offers?.length ?? 0) + attached.length
  const interfaceTitle = selected?.title ?? (choice?.kind === 'service' ? service?.name : undefined)
    ?? (interfaceCount === 1 ? offers?.[0]?.title ?? attached[0]?.name : undefined) ?? 'Interface'
  const previewable = !!interfaceCount || !!choice || !!error
  const openProject = () => setPanel({type: 'interface'})
  const toggleProject = () => panel?.type === 'interface' ? setPanel(undefined) : openProject()
  // A site served on this computer also opens in the person's own browser.
  const siteUrl = choice?.kind === 'service' && api.sameHost ? service?.observation?.url || undefined : undefined
  // The thread's one status; a conversation tells what it is doing in its own
  // progress account, so the header names only states the person must notice.
  const status = thread ? threadStatus(thread) : state.work && state.execution ? executionStatus(state.execution, !!state.execution.port?.output) : undefined
  const connected = state.status === 'connected' || state.status === 'connecting' && !!state.execution
  const headerStatus = !connected ? state.status === 'offline' && !state.error ? 'Reconnecting…' : state.status
    : status && status.label !== 'Ready' && !(conversation && status.working) ? status.label : undefined
  const failure = connected && !!status?.problem
  // Cloud's refusal of an unadmitted model call is the response's outcome, shown as such.
  const outcome = state.execution?.outcome, refusal = outcome?.status === 'failed' ? cloudRefusal(outcome.content) : undefined
  const closePanel = () => setPanel(undefined)
  const openSite: LinkResolver = href => {
    const site = serviceAt(services, href)
    return site && {title: site.name, open: () => {setChoice({kind: 'service', id: site.id}); setProjectFocus({id: 'preview'}); openProject()}}
  }
  // A look beside the conversation pins nothing: the taskbar holds what the
  // person opened as its own view. A card in the conversation opens its thread
  // in the pane; a card in that thread opens its own thread in its place, and
  // one already on the way back returns there.
  const showReference = onReference ?? ((reference: OpenedReference) => {
    api.log.scope('client').emit('info', 'client.panel', {reason: 'open'})
    setPanel({type: 'agent', threads: [{kind: reference.kind, id: reference.id}]})})
  const openThread = useCallback((reference: OpenedReference) => setPanel(current => {
    const threads = current?.type === 'agent' ? current.threads : [], index = threads.findIndex(item => item.id === reference.id && item.kind === reference.kind)
    return {type: 'agent', threads: index < 0 ? [...threads, {kind: reference.kind, id: reference.id}] : threads.slice(0, index + 1)}
  }), [])
  const backThread = useCallback(() => setPanel(current => current?.type === 'agent' && current.threads.length > 1
    ? {type: 'agent', threads: current.threads.slice(0, -1)} : undefined), [])
  const opened = useMemo(() => panel?.type === 'agent' ? panel.threads : [], [panel])
  const openAttachment = (parts: readonly MediaPart[], index: number) => setPanel({type: 'attachment', parts, index, dock: false})
  const presentSurface = useCallback(() => true, [])
  const interfaceContent = choice?.kind === 'service' ? service ? <ServiceContent service={service} api={api} revision={revision} />
    : <Text accessibilityRole="alert" style={{padding:scaled(20),color:color.secondary}}>The selected service interface is no longer available.</Text> : error && !offers ? <View style={{padding:scaled(24),gap:scaled(12)}}>
    <Notice>{error}</Notice>
    <Button label="Retry session interfaces" onPress={()=>setAttempt(value=>value+1)} />
  </View> : !offers ? <ActivityIndicator accessibilityLabel="Loading session interfaces" color={color.accent} />
    : choice?.kind === 'offer' ? <OfferView key={JSON.stringify(choice.reference)} api={api} offer={selected} identity={environment.identity} />
      : <ScrollView style={{flex:1}} contentContainerStyle={{padding:scaled(16),gap:scaled(8)}}>
        {offers.map(offer => {const reason=offerUnavailable(offer,formats,api.sameHost);return <View key={JSON.stringify(offerReference(offer))}>
          <Button label={offer.title} disabled={!!reason} onPress={()=>setChoice({kind:'offer',reference:offerReference(offer)})} />
          {!!reason && <Text style={{color:color.secondary}}>{reason}</Text>}</View>})}
        {attached.map(service => <Button key={service.id} label={service.name} onPress={()=>setChoice({kind:'service',id:service.id})} />)}
      </ScrollView>
  // Several interfaces, or a chosen one that went away, are chosen again
  // beside the interface itself: in the dock, or in the window bar when the
  // interface is the whole view.
  const chooser = choice && (interfaceCount > 1 || choice.kind==='offer' && !selected || choice.kind==='service' && !service)
    ? <Button label="Choose interface" icon="interfaces" compact onPress={() => setChoice(null)} /> : undefined
  // The project panel is one workspace of tabs: the result is a tab beside the
  // open files, which the person cannot close, and its actions are its own.
  const preview: PaneView | undefined = previewable ? {content: interfaceContent,
    tab: {id: 'preview', title: interfaceTitle, icon: choice?.kind === 'service' ? 'globe' : 'interface'},
    actions: <>{chooser}{siteUrl && <Button label="Open in browser" icon="external" compact
      onPress={() => {void Promise.resolve(openExternalLink(siteUrl)).catch(error => setPresentationError(error instanceof Error ? error.message : 'Could not open the site'))}} />}</>} : undefined
  const viewer = panel?.type === 'attachment' ? <AttachmentViewer {...panel} environment={environment} api={api} close={closePanel}
    onIndex={index=>setPanel({...panel,index})} onDock={()=>setPanel({...panel,dock:!panel.dock})} /> : undefined
  // A narrow window shows the thread over the conversation, which it goes back to.
  const auxiliary = panel && (panel.type !== 'attachment' || panel.dock) ? (_resizing: boolean, docked: boolean) =>
    panel.type === 'agent' && companion && state.machineId && state.generation !== undefined ? <ThreadPane key={companion.kind + ':' + companion.id} api={api} environment={environment}
      destination={{kind: companion.kind, id: companion.id, machineId: state.machineId, generation: state.generation}}
      services={services} componentViews={componentViews} onReference={openThread} active={active} covers={!docked} manageAgent={manageAgent} close={closePanel}
      back={panel.threads.length > 1 ? {label: 'Back to previous thread', onPress: backThread} : docked ? undefined : {label: 'Back to conversation', onPress: closePanel}} />
    : panel.type === 'activity' ? <Activity api={api} executionId={state.executionId} threadId={threadId} close={closePanel}
        output={!conversation && state.execution?.port?.output ? {cursor: state.execution.portCursor, environment,
          onOpen: (parts, index) => setPanel({type: 'attachment', parts, index, dock: false})} : undefined} />
        : panel.type === 'interface' ? <WorkspacePane api={api} view={code} storage={environment.storage} presentation={views} views={preview ? [preview] : []}
          focus={projectFocus} actions={<Button label="Close side panel" icon="close" compact onPress={closePanel} />} />
        : panel.type === 'surface' ? <View style={{flex: 1, minHeight: 0}}>
          <PanelHeader title={panel.title} close={closePanel} />
          <Surface key={`${panel.source.surface}/${panel.source.revision}`} api={api} source={panel.source} identity={environment.identity} autoOpen={presentSurface} viewport onOpen={openAttachment} />
        </View> : viewer : undefined
  // The conversation's own settings live in its menu, not beside the composer.
  const settings = useSyncExternalStore(feed?.subscribe ?? unsubscribed, () => feed?.snapshot().settings)
  const [sessionSettings, setSessionSettings] = useState(false), [stopping, setStopping] = useState(false)
  const activity: MenuAction = {label: 'Activity', icon: 'activity', selected: panel?.type === 'activity', onPress: () => setPanel(panel?.type === 'activity' ? undefined : {type: 'activity'})}
  const separate: MenuAction[] = target && !environment.presentation.dedicated && environment.presentation.placements.includes('independent') ? [{label: 'Open in new window', icon: 'external',
    onPress: () => {void openThreadWindow(environment, target).then(error => {if (error) setPresentationError(error)})}}] : []
  // A session's first thread ends the session, and every thread in it, when it stops.
  const ends = thread?.parentThreadId === undefined
  // A menu offers what can be done with what it opens from. A thread beside a
  // conversation is not its agent: closing its panel leaves it working, and
  // stopping it is named as such and confirmed first.
  const menu: MenuAction[][] = pane ? [
    [activity, ...separate],
    [{label: 'Close panel', icon: 'close', onPress: pane.close}],
    thread && !thread.closed ? [{label: ends ? 'End session…' : 'Stop thread…', icon: 'stop', disabled: state.status !== 'connected', onPress: () => setStopping(true)}] : [],
  ] : [
    [
      ...(newConversation && !state.work ? [{label: 'New conversation', icon: 'compose' as const,
        disabled: !!state.selecting || !!state.launching || state.status !== 'connected', onPress: newConversation}] : []),
      activity,
    ],
    target ? [
      ...separate,
      ...(environment.presentation.showFiles ? [{label: 'Show files', icon: 'folder-open' as const,
        onPress: () => {void environment.presentation.showFiles!().catch(error => setPresentationError(error instanceof Error ? error.message : 'The files could not be shown'))}}] : []),
      ...(environment.presentation.shortcut ? [{label: 'Save agent shortcut', icon: 'download' as const, onPress: shortcut}] : []),
    ] : [],
    [
      ...(feed && settings?.options.length ? [{label: 'Session settings', icon: 'options' as const, onPress: () => setSessionSettings(true)}] : []),
      ...(manage && !state.work ? [{label: 'Agent settings', icon: 'settings' as const, onPress: manage}] : []),
      ...(close ? [{label: 'Close agent', icon: 'close' as const, onPress: close}] : []),
    ],
  ]
  // The taskbar already shows the agent's icon and name; the window names it
  // once, and its options open from that name.
  useWindowTitle({title: agent ? displayName(agent) : state.work ? displayName(state.work.target.definition) : 'Berry', status: headerStatus, problem: failure,
    // An entry names what it opens and appears only while it has something to show.
    actions: conversation ? previewable || code ? <Button label={previewable ? interfaceTitle : code!.title} icon={previewable ? 'interface' : 'code'}
      selected={panel?.type === 'interface'} onPress={toggleProject} /> : undefined : chooser,
    menu: {label: 'Agent menu', title: pane ? 'Thread options' : 'Agent options', groups: menu}}, active)
  // A comment on something selected here, in the conversation or its dock, is sent to this conversation.
  return <View testID="agent-workspace" {...{dataSet: {threadId}}} style={{flex: 1, minWidth: 0, minHeight: 0}}>
    <SelectionComment conversation={feed} machine={machine} served={served}>
    <WorkArea title="" header={false} storage={environment.storage} wide={panel?.type==='interface'} pane={panel?.type === 'agent'} auxiliary={auxiliary}>
    <LinkDestinations.Provider value={openSite}>
    <OpenedReferences.Provider value={opened}>
    {sessionSettings && feed && <SessionSettings conversation={feed} close={() => setSessionSettings(false)} />}
    {stopping && pane && <Dialog title={ends ? 'End this session' : 'Stop this thread'} close={() => setStopping(false)}>
      <Text style={{color: color.ink}}>{`${agent ? displayName(agent) : 'The agent'} ${ends ? 'and every thread of this session stop' : 'stops working on this thread'} now. Steps already under way may not finish. Its messages and files stay.`}</Text>
      <Text style={{color: color.secondary}}>To only hide it, close the panel instead.</Text>
      <Button label={ends ? 'End session' : 'Stop thread'} disabled={state.status !== 'connected'} onPress={() => {setStopping(false); pane.stop()}} />
    </Dialog>}
    {!!presentationError && <Text accessibilityRole="alert" style={{color:color.danger,padding:scaled(12)}}>{presentationError}</Text>}
    {!!refusal && <Text accessibilityRole="alert" style={{color:color.danger,padding:scaled(12)}}>{refusal}</Text>}
    {!!viewState.error && <Text accessibilityRole="alert" style={{color:color.danger,padding:scaled(12)}}>{viewState.error}</Text>}
    {state.work && <Text style={{color:color.secondary,padding:scaled(12)}}>This work is observed here. Send changes to its coordinating agent.</Text>}
    {/* Hosted interface documents survive navigation. The feed's measurements
        belong to the active Conversation; a later visit can supply a new one
        with the same thread and history range. Never reuse its old list. */}
    {!state.work && !conversation && (offers === undefined || !!interfaceCount || !!choice || !!error) ? interfaceContent
      // The conversation runs under the window bar unless a notice already stands below it.
      : feed ? active ? <WindowInset.Provider value={presentationError || viewState.error ? 0 : under}>
        <ConversationFeed conversation={feed} api={api} environment={environment}
        onOpen={openAttachment} onPresent={(source, title) => setPanel({type: 'surface', source, title})}
        onReference={showReference} newConversation={newConversation} manage={manage} served={served}
        thread={id => findThread(state.sessions, id)} /></WindowInset.Provider> : null
        : <Activity api={api} executionId={state.executionId} threadId={threadId} output={state.execution?.port?.output
          ? {cursor: state.execution.portCursor, environment, onOpen: openAttachment} : undefined} />}
    {panel?.type==='attachment' && !panel.dock && viewer}
    </OpenedReferences.Provider>
    </LinkDestinations.Provider>
  </WorkArea>
    </SelectionComment>
  </View>
}

const unsubscribed = () => () => {}

// A thread beside the conversation, as in a chat app: the same workspace as the
// main view over the exact thread, under a bar that names its agent and
// state, with its own presentation and draft lifetime. The existing Client
// verifies the destination; opening and closing the pane only read. Its
// menu is the thread's own, and stopping the thread there is confirmed.
function ThreadPane({api, environment, destination, services, componentViews, back, close, onReference, active, covers, manageAgent}: {
  api: Api; environment: Environment; destination: Destination; services: readonly ServiceView[];
  componentViews: readonly InstalledComponentView[]; back: BarControl | undefined; close(): void; onReference(reference: OpenedReference): void
  active: boolean; covers: boolean
  manageAgent: ((id: string) => void) | undefined
}) {
  const viewId = `${environment.presentation.viewId.slice(0, 120)}:dock`
  const client = useMemo(() => new Client(api, environment.storage, environment.identity, viewId, destination),
    [api, environment, viewId, destination.machineId, destination.generation, destination.id,destination.kind])
  const views = useMemo(() => new Views(environment.storage, viewScope(destination.machineId, destination.generation, viewId)),
    [environment, destination.machineId, destination.generation, viewId])
  useEffect(() => {void client.connect(); void views.load(); return () => client.close()}, [client, views])
  const state = useSyncExternalStore(client.subscribe, client.snapshot)
  const {color, scaled} = useStyle()
  const agent = selectedAgent(state), thread = selectedThread(state)
  const status = thread ? threadStatus(thread) : state.work && state.execution ? executionStatus(state.execution, !!state.execution.port?.output) : undefined
  return <WindowPane active={active} covers={covers} back={back} close={covers ? undefined : {label: 'Close side panel', onPress: close}} menu="Thread menu"
    icon={agent && <AgentIcon name={displayName(agent)} icons={agent.icons} size={20} />}
    status={status?.label} problem={!!status?.problem}>
  {!state.threadId && !state.work ? <View style={{flex: 1}}>
    {state.error ? <View style={{padding: scaled(16), gap: scaled(12)}}><Notice>{state.error}</Notice>
      <Button label="Reconnect agent workspace" onPress={() => {void client.connect()}} /></View>
      : <ActivityIndicator accessibilityLabel="Opening agent workspace" color={color.accent} />}
  </View> : <AgentWorkspace api={api} state={state} feed={client.conversation} environment={environment} views={views}
    manage={manageAgent && state.agentId && state.agents?.some(agent => agent.id === state.agentId) ? () => manageAgent(state.agentId!) : undefined}
    pane={{close, stop: () => {void client.closeThread()}}}
    services={services} componentViews={componentViews} onReference={onReference} active={active} />}
  </WindowPane>
}
