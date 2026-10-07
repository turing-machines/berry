import {useCallback, useEffect, useRef, useState, type ReactNode} from 'react'
import {ActivityIndicator, ScrollView, Text, View} from 'react-native'
import type {Api, ConversationUpdate} from '../../../shared/api.ts'
import type {Destination} from '../../../shared/destination.ts'
import type {SurfaceReference} from '../../../../machine/ui/content.ts'
import {Surface, type InterfaceOffer} from './surface.tsx'
import {Button} from './button.tsx'
import {useTheme} from '../theme.tsx'
import {selectedAgent, type Snapshot} from '../conversation.ts'
import type {Environment} from '../platform/contracts.ts'
import {WorkArea} from './work-area.tsx'
import {Activity} from './activity.tsx'
import {BrowserPane} from './browser.tsx'
import {AttachmentViewer, type MediaPart} from './attachments.tsx'
import {ServiceContent, type ServiceView} from './service.tsx'
import {displayName} from './collection.tsx'
import {Dialog} from '../platform/dialog'
import {ActionMenu, type MenuAction} from '../platform/action-menu'
import {serviceHasView} from '../views.ts'

// An explicit offer opening publishes and mounts through the existing owner UI
// resource. Launcher and instance presentation use exactly this operation.
export function OfferView({api, offer, identity}: {api:Api; offer:InterfaceOffer; identity():string}) {
  const {color}=useTheme()
  const [source,setSource]=useState<SurfaceReference>()
  const [error,setError]=useState('')
  const [attempt,setAttempt]=useState(0)
  const open=useCallback(()=>true,[])
  useEffect(()=>{
    const controller=new AbortController()
    setSource(undefined);setError('')
    if(!offer.available){setError(offer.reason??'Interface is unavailable');return}
    void api.resource('ui',controller.signal,{operation:'launch',root:offer.root,name:offer.name,requestId:'launcher',
      ...(offer.instanceId?{instanceId:offer.instanceId}:{})}).then(value=>{
        if(!controller.signal.aborted)setSource(value as SurfaceReference)
      }).catch(error=>{if(!controller.signal.aborted)setError(error instanceof Error?error.message:'Could not open interface')})
    return()=>controller.abort()
  },[api,offer.root,offer.name,offer.instanceId,offer.available,offer.reason,attempt])
  if(error)return <View style={{padding:20,gap:12}}><Text accessibilityRole="alert" style={{color:color.danger}}>{error}</Text>
    <Button label="Retry interface launch" onPress={()=>setAttempt(value=>value+1)} /></View>
  return source?<Surface key={`${source.surface}/${source.revision}`} api={api} source={source} identity={identity} autoOpen={open} viewport />
    :<ActivityIndicator accessibilityLabel="Opening interface" color={color.accent} />
}

// Presentation is resolved from the exact retained instance, independently of
// installation membership and of which client or Tool created the execution.
// Opening a view never starts replacement work or attaches undeclared authority.
type Panel = {type: 'activity' | 'browser' | 'interface'}
  | {type: 'attachment'; parts: readonly MediaPart[]; index: number; dock: boolean}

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

export function InstanceView({api, state, environment, services, close, newConversation, manage, children}: {
  api: Api; state: Snapshot; environment: Environment; close?: () => void;
  services: readonly ServiceView[];
  newConversation?: (() => void) | undefined; manage?: (() => void) | undefined
  children(onOpen: (parts: readonly MediaPart[], index: number) => void): ReactNode
}) {
  const {color}=useTheme()
  const {instanceId} = state
  const agent = selectedAgent(state)
  const conversation = agent?.conversation ?? false
  const ui = state.resources?.includes('ui') ?? false
  const [offers,setOffers]=useState<InterfaceOffer[]>()
  const [selected,setSelected]=useState<InterfaceOffer>()
  const [selectedService,setSelectedService]=useState<string>()
  const attached = services.filter(service => service.instanceId === instanceId && serviceHasView(service))
  const service = attached.find(service => service.id === selectedService)
  const seenServices = useRef(new Set<string>())
  const [error,setError]=useState('')
  const [attempt,setAttempt]=useState(0)
  const [panel,setPanel]=useState<Panel>()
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
    ? {kind: 'instance', id: instanceId, machineId: state.machineId, generation: state.generation} : undefined
  const share = () => {
    if (target) void environment.presentation.share(target).catch(error => setPresentationError(error instanceof Error ? error.message : 'Could not share the agent link'))
  }
  const shortcut = () => {
    if (target) void environment.presentation.shortcut?.(target).then(result => {
      if (result.status === 'failed') setPresentationError(result.message)
      else if (result.status === 'unsupported') setPresentationError('Agent shortcuts are unavailable in this client.')
    }).catch(error => setPresentationError(error instanceof Error ? error.message : 'Could not save the shortcut'))
  }
  const browserAvailable = state.resources?.includes('browser') ?? false
  const browserCall = state.execution?.calls.findLast(call => call.target?.definition.name.startsWith('browser_'))?.id
  const observedCall = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (browserAvailable && browserCall && browserCall !== observedCall.current) {
      observedCall.current = browserCall
      setPanel({type: 'browser'})
    }
  }, [browserAvailable, browserCall])
  useEffect(()=>{
    const controller=new AbortController()
    setOffers(undefined);setSelected(undefined);setSelectedService(undefined);setError('');seenServices.current.clear()
    if(!instanceId||!ui){setOffers([]);return}
    void api.resource('ui',controller.signal,{operation:'offers',instanceId}).then(value=>{
      if(controller.signal.aborted)return
      const items=(value as {items:InterfaceOffer[]}).items
      setOffers(items)
      if(items.length===1)setSelected(items[0]!)
      if(items.length && conversation)setPanel(current => current ?? {type: 'interface'})
    }).catch(error=>{
      if(!controller.signal.aborted){
        setError(error instanceof Error?error.message:'Instance interfaces unavailable')
        if(conversation)setPanel(current => current ?? {type: 'interface'})
      }
    })
    return()=>controller.abort()
  },[api,instanceId,state.executionId,ui,attempt,conversation])
  useEffect(() => {
    if (selectedService && !attached.some(service => service.id === selectedService)) setSelectedService(undefined)
    const fresh = attached.filter(service => !seenServices.current.has(service.id))
    attached.forEach(service => seenServices.current.add(service.id))
    if (!fresh.length) return
    if (!selected && !selectedService && !offers?.length && attached.length === 1) setSelectedService(attached[0]!.id)
    if (conversation) setPanel(current => current ?? {type: 'interface'})
  }, [services, instanceId, offers, selected, selectedService, conversation])
  const interfaceCount = (offers?.length ?? 0) + attached.length
  const outcome = state.execution?.outcome
  const failure = !!outcome && outcome.status !== 'completed' && outcome.status !== 'cancelled'
  const responseStatus = outcome ? {completed:'Response completed',cancelled:'Response stopped',failed:'Response failed',deadline:'Time limit reached',unknown:'Response interrupted'}[outcome.status] : undefined
  const status = state.status === 'connected' || state.status === 'connecting' && state.execution
    ? state.execution?.status === 'running' ? 'Running' : failure ? responseStatus
      : agent && !agent.available ? 'History' : conversation ? 'Conversation' : 'Ready'
    : state.status === 'offline' && !state.error ? 'Reconnecting…' : state.status
  const headerStatus = status === 'Conversation' || status === 'Ready' ? undefined : status
  const closePanel = () => setPanel(undefined)
  const interfaceContent = service ? <ServiceContent service={service} /> : error ? <View style={{padding:24,gap:12}}>
    <Text accessibilityRole="alert" style={{color:color.danger}}>{error}</Text>
    <Button label="Retry instance interfaces" onPress={()=>setAttempt(value=>value+1)} />
  </View> : !offers ? <ActivityIndicator accessibilityLabel="Loading instance interfaces" color={color.accent} />
    : selected ? <OfferView key={`${selected.root}/${selected.name}/${selected.instanceId??''}`} api={api} offer={selected} identity={environment.identity} />
      : <ScrollView style={{flex:1}} contentContainerStyle={{padding:16,gap:8}}>
        {offers.map(offer => <Button key={`${offer.root}/${offer.name}`} label={offer.title} onPress={()=>setSelected(offer)} />)}
        {attached.map(service => <Button key={service.id} label={service.name} onPress={()=>{setSelected(undefined);setSelectedService(service.id)}} />)}
      </ScrollView>
  const viewer = panel?.type === 'attachment' ? <AttachmentViewer {...panel} environment={environment} close={closePanel}
    onIndex={index=>setPanel({...panel,index})} onDock={()=>setPanel({...panel,dock:!panel.dock})} /> : undefined
  const auxiliary = panel && (panel.type !== 'attachment' || panel.dock) ? (resizing:boolean) =>
    panel.type === 'browser' ? <BrowserPane api={api} resizing={resizing} close={closePanel} />
      : panel.type === 'activity' ? <Activity key={state.executionId} api={api} executionId={state.executionId} close={closePanel} />
        : panel.type === 'interface' ? interfaceContent : viewer : undefined
  const menu: MenuAction[][] = [
    [
      ...(newConversation ? [{label: 'New conversation', icon: 'add-outline' as const,
        disabled: !!state.selecting || !!state.launching || state.status !== 'connected', onPress: newConversation}] : []),
      {label: 'Activity', icon: 'pulse-outline', selected: panel?.type === 'activity', onPress: () => setPanel(panel?.type === 'activity' ? undefined : {type: 'activity'})},
      ...(interfaceCount > 1 && (selected || service) ? [{label: 'Choose interface', icon: 'list-outline' as const,
        onPress: () => {setSelected(undefined); setSelectedService(undefined); if (conversation) setPanel({type: 'interface'})}}] : []),
    ],
    target ? [
      ...(!environment.presentation.dedicated && environment.presentation.placements.includes('independent') ? [{label: 'Open in new window', icon: 'open-outline' as const,
        onPress: () => {void openInstanceWindow(environment, target).then(error => {if (error) setPresentationError(error)})}}] : []),
      {label: 'Share agent link', icon: 'share-outline', onPress: share},
      ...(environment.presentation.shortcut ? [{label: 'Save agent shortcut', icon: 'download-outline' as const, onPress: shortcut}] : []),
    ] : [],
    [
      ...(manage ? [{label: 'Agent settings', icon: 'options-outline' as const, onPress: manage}] : []),
      ...(installed?.available && state.execution?.outcome ? [{label: updating ? 'Checking connections…' : 'Update conversation connections', icon: 'refresh-outline' as const,
        disabled: updating || state.status !== 'connected', onPress: () => {void updateConnections()}}] : []),
    ],
  ]
  return <WorkArea title={agent ? displayName(agent) : 'Berry'} status={headerStatus} problem={failure} close={close}
    storage={environment.storage} wide={panel?.type==='interface'||panel?.type==='browser'} auxiliary={auxiliary} actions={<>
      {browserAvailable && <Button label="Browser" icon="globe-outline" compact selected={panel?.type==='browser'} onPress={()=>setPanel(panel?.type==='browser'?undefined:{type:'browser'})} />}
      {conversation && (!!interfaceCount || !!error) && <Button label="Interface" icon="albums-outline" compact selected={panel?.type==='interface'} onPress={()=>setPanel(panel?.type==='interface'?undefined:{type:'interface'})} />}
      <ActionMenu label="More options" title="Agent options" groups={menu} />
    </>}>
    {update && <Dialog title="Update conversation connections" close={() => {if (!updating) setUpdate(undefined)}}>
      <Text style={{color: color.ink, lineHeight: 22}}>Use this agent's selected connections in the same conversation. Your messages and saved data stay. Instructions and permissions must match. Nothing runs until you send a message.</Text>
      <Button label={updating ? 'Updating…' : 'Use selected connections'} primary disabled={updating} onPress={() => {void updateConnections(update)}} />
    </Dialog>}
    {!!presentationError && <Text accessibilityRole="alert" style={{color:color.danger,padding:12}}>{presentationError}</Text>}
    {!conversation && (offers === undefined || !!interfaceCount || !!error) ? interfaceContent
      : children((parts,index)=>setPanel({type:'attachment',parts,index,dock:false}))}
    {panel?.type==='attachment' && !panel.dock && viewer}
  </WorkArea>
}
