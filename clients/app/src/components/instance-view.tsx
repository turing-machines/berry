import {useCallback, useEffect, useRef, useState, type ReactNode} from 'react'
import {ActivityIndicator, ScrollView, Text, View} from 'react-native'
import type {Api} from '../../../shared/api.ts'
import {encodeDestination} from '../../../shared/destination.ts'
import type {SurfaceReference} from '../../../../machine/ui/content.ts'
import {Surface, type InterfaceOffer} from './surface.tsx'
import {Button} from './button.tsx'
import {useTheme} from '../theme.tsx'
import {selectedAgent, type Snapshot} from '../conversation.ts'
import type {Environment} from '../platform/environment.ts'
import {WorkArea} from './work-area.tsx'
import {Activity} from './activity.tsx'
import {BrowserPane} from './browser.tsx'
import {AttachmentViewer, type MediaPart} from './attachments.tsx'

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

export function InstanceView({api, state, environment, close, children}: {
  api: Api; state: Snapshot; environment: Environment; close?: () => void;
  children(onOpen: (parts: readonly MediaPart[], index: number) => void): ReactNode
}) {
  const {color}=useTheme()
  const {instanceId} = state
  const agent = selectedAgent(state)
  const conversation = agent?.conversation ?? false
  const ui = state.resources?.includes('ui') ?? false
  const [offers,setOffers]=useState<InterfaceOffer[]>()
  const [selected,setSelected]=useState<InterfaceOffer>()
  const [error,setError]=useState('')
  const [attempt,setAttempt]=useState(0)
  const [panel,setPanel]=useState<Panel>()
  const [windowError,setWindowError]=useState('')
  const browserAvailable = (state.resources?.includes('browser') ?? false) && environment.browserHostAvailable !== false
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
    setOffers(undefined);setSelected(undefined);setError('')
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
  },[api,instanceId,ui,attempt,conversation])
  const outcome = state.execution?.outcome
  const failure = !!outcome && outcome.status !== 'completed' && outcome.status !== 'cancelled'
  const responseStatus = outcome ? {completed:'Response completed',cancelled:'Response stopped',failed:'Response failed',deadline:'Time limit reached',unknown:'Response interrupted'}[outcome.status] : undefined
  const status = state.status === 'connected' || state.status === 'connecting' && state.execution
    ? state.execution?.status === 'running' ? 'Working' : failure ? responseStatus
      : conversation ? 'Conversation' : 'Ready'
    : state.status === 'offline' && !state.error ? 'Reconnecting…' : state.status
  const closePanel = () => setPanel(undefined)
  const openWindow = () => {
    if (!environment.openWindow || !state.machineId || state.generation === undefined || !instanceId) return
    setWindowError('')
    void environment.openWindow(encodeDestination({kind: 'instance', machineId: state.machineId, generation: state.generation, instanceId, presentation: 'window'}))
      .catch(error => setWindowError(error instanceof Error ? error.message : 'Could not open the agent window'))
  }
  const interfaceContent = error ? <View style={{padding:24,gap:12}}>
    <Text accessibilityRole="alert" style={{color:color.danger}}>{error}</Text>
    <Button label="Retry instance interfaces" onPress={()=>setAttempt(value=>value+1)} />
  </View> : !offers ? <ActivityIndicator accessibilityLabel="Loading instance interfaces" color={color.accent} />
    : selected ? <OfferView key={`${selected.root}/${selected.name}/${selected.instanceId??''}`} api={api} offer={selected} identity={environment.identity} />
      : <ScrollView style={{flex:1}} contentContainerStyle={{padding:16,gap:8}}>
        {offers.map(offer => <Button key={`${offer.root}/${offer.name}`} label={offer.title} onPress={()=>setSelected(offer)} />)}
      </ScrollView>
  const viewer = panel?.type === 'attachment' ? <AttachmentViewer {...panel} environment={environment} close={closePanel}
    onIndex={index=>setPanel({...panel,index})} onDock={()=>setPanel({...panel,dock:!panel.dock})} /> : undefined
  const auxiliary = panel && (panel.type !== 'attachment' || panel.dock) ? (resizing:boolean) =>
    panel.type === 'browser' ? <BrowserPane api={api} resizing={resizing} close={closePanel} />
      : panel.type === 'activity' ? <Activity key={state.executionId} api={api} executionId={state.executionId} close={closePanel} />
        : panel.type === 'interface' ? interfaceContent : viewer : undefined
  return <WorkArea title={agent?.title??agent?.name??'Berry'} status={status} problem={failure} close={close}
    storage={environment.storage} wide={panel?.type==='interface'||panel?.type==='browser'} auxiliary={auxiliary} actions={<>
      {browserAvailable && <Button label="Browser" icon="globe-outline" compact selected={panel?.type==='browser'} onPress={()=>setPanel(panel?.type==='browser'?undefined:{type:'browser'})} />}
      {(offers?.length??0)>1 && selected && <Button label="Choose interface" icon="list-outline" compact onPress={()=>{setSelected(undefined);if(conversation)setPanel({type:'interface'})}} />}
      {conversation && (!!offers?.length || !!error) && <Button label="Interface" icon="albums-outline" compact selected={panel?.type==='interface'} onPress={()=>setPanel(panel?.type==='interface'?undefined:{type:'interface'})} />}
      <Button label="Activity" icon="pulse-outline" compact selected={panel?.type==='activity'} onPress={()=>setPanel(panel?.type==='activity'?undefined:{type:'activity'})} />
      {environment.openWindow && instanceId && <Button label="Open in new window" icon="open-outline" compact onPress={openWindow} />}
    </>}>
    {!!windowError && <Text accessibilityRole="alert" style={{color:color.danger, padding:12}}>{windowError}</Text>}
    {!conversation && (offers === undefined || !!offers.length || !!error) ? interfaceContent
      : children((parts,index)=>setPanel({type:'attachment',parts,index,dock:false}))}
    {panel?.type==='attachment' && !panel.dock && viewer}
  </WorkArea>
}
