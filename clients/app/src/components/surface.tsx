import {Gallery,type MediaPart} from './attachments.tsx'
import {Notice} from '../ui/notice.tsx'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import type { SurfaceReference } from '../../../../machine/ui/content.ts'
import type { Api } from '../../../shared/api.ts'
import { SiteView } from '../platform/site'
import {Preview} from '../platform/preview'
import {onDocumentClose} from '../platform/document-lifetime'
import { useTheme } from '../ui/theme.tsx'
import { Button } from '../ui/button.tsx'
import { UIOutbox, type UIRequest } from '../ui-outbox.ts'
import { uiStorage } from '../platform/ui-storage'
import {InputRequestView} from './input-request.tsx'
import {InteractionView} from './interaction.tsx'
import {readResolvedSurface, type ResolvedSurface} from '../../../../server/observations.ts'
import {publicationUnavailable, siteUnavailable} from '../presentation.ts'
import {formats} from '../platform/site-support'
import {catalogAction} from '../ui-catalog-actions.ts'
import {useConversationAccess} from './conversation-access.tsx'
export type {SurfaceView} from '../../../../server/observations.ts'
export type {InterfaceOffer} from '../../../../server/presentation.ts'

// History is inert. A captured catalog document without callable actions may
// render on replay; arbitrary documents still require an explicit opening.
// This component has no conversation dependency and owns no application state.
export function Surface({api, source, identity, onInstance, onOpen, autoOpen, onReady, conversation=false, viewport=false, historical=false}: {api: Api; source: SurfaceReference; identity(): string; onInstance?: ((id: string, kind?: 'instance' | 'execution') => void) | undefined; onOpen?: (parts:readonly MediaPart[],index:number) => void; autoOpen?: () => boolean; onReady?:(()=>void)|undefined; conversation?:boolean; viewport?:boolean; historical?:boolean}) {
  const {color} = useTheme()
  const onConversationAccess = useConversationAccess()
  const [opened, setOpened] = useState(false)
  const [height, setHeight] = useState(180)
  useEffect(() => {if (autoOpen?.()) setOpened(true)}, [autoOpen])
  const [value, setValue] = useState<ResolvedSurface>()
  const inputResponse=value?.inputResponse ?? value?.interactionResponse
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [outbox, setOutbox] = useState<UIOutbox>()
  const current = useRef<UIOutbox | undefined>(undefined)
  const machine = useRef<{machineId: string; generation: number} | undefined>(undefined)
  const [pending, setPending] = useState<UIRequest[]>([])
  const [result, setResult] = useState('')
  const acknowledging=useRef(new Set<string>())
  useEffect(() => {
    const controller = new AbortController()
    current.current = undefined
    machine.current = undefined
    setOutbox(undefined); setPending([]); setResult('')
    void api.info(controller.signal).then(async info => {
      const box = new UIOutbox(uiStorage, {machineId: info.machineId, generation: info.generation, source},
        command => api.resource('ui', new AbortController().signal, command))
      const items = await box.list()
      if (!controller.signal.aborted) {machine.current = info; current.current = box; setOutbox(box); setPending(items)}
    }).catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'UI action storage unavailable') })
    return () => {controller.abort(); current.current = undefined; machine.current = undefined}
  }, [api, source.surface, source.revision, attempt])
  const refresh = useCallback(async (box: UIOutbox) => {
    try { const items = await box.list(); if (current.current === box) setPending(items) }
    catch (error) { if (current.current === box) setError(error instanceof Error ? error.message : 'UI storage unavailable') }
  }, [])
  const onFile=useCallback((part:MediaPart)=>onOpen?.([part],0),[onOpen])
  const dispatch = useCallback(async (command: unknown) => {
    if (!outbox) throw new Error('UI action storage is unavailable; nothing was sent')
    try { return await outbox.handle(command) }
    finally { await refresh(outbox) }
  }, [outbox, refresh])
  const bridge = useCallback(async (command: unknown) => {
    if (historical) throw new Error('This is a saved version. Use the latest card to act.')
    const catalog = catalogAction(command, {api, source, opened, value, machine: machine.current, current: () => machine.current, onInstance, onFile, onConversationAccess})
    return catalog ?? dispatch(command)
  }, [dispatch, api, opened, value?.format, value?.current, value?.instanceId, source, onInstance, onFile, onConversationAccess, historical])
  const recover = async (item: UIRequest) => {
    if (!outbox) return
    try {
      await outbox.retry(item.requestId)
      const observed = await outbox.inspect(item.requestId)
      if (current.current === outbox) { setResult(JSON.stringify(observed)); setError('') }
    } catch (error) { if (current.current === outbox) setError(error instanceof Error ? error.message : 'Delivery is unconfirmed') }
    finally { await refresh(outbox) }
  }
  const acknowledge = async (item: UIRequest) => {
    if (!outbox) return
    try { await outbox.acknowledge(item.requestId); if (current.current === outbox) setError('') }
    catch (error) { if (current.current === outbox) setError(error instanceof Error ? error.message : 'Result is unconfirmed') }
    finally { await refresh(outbox) }
  }
  useEffect(()=>{
    if (!outbox || !inputResponse?.outcome) return
    for (const item of pending) {
      if (!item.receipt || 'refused' in item.receipt || acknowledging.current.has(item.requestId)) continue
      acknowledging.current.add(item.requestId)
      void outbox.acknowledge(item.requestId).then(()=>refresh(outbox)).catch(error=>{
        if(current.current===outbox)setError(error instanceof Error ? error.message : 'Result is unconfirmed')
      }).finally(()=>acknowledging.current.delete(item.requestId))
    }
  },[outbox,inputResponse?.outcome,pending,refresh])
  useEffect(() => {
    const mount = identity()
    const controller = new AbortController()
    let renewal: ReturnType<typeof setTimeout> | undefined
    let inputPoll: ReturnType<typeof setTimeout> | undefined
    let mounting: Promise<unknown> | undefined
    setValue(previous => {
      if (previous?.surface !== source.surface || previous.revision !== source.revision) return undefined
      const {url: _, ...retained} = previous
      return retained
    }); setError('')
    const release = (keepalive = false) => api.resource('ui', new AbortController().signal, {operation: 'unmount', source, mount}, {keepalive}).catch(() => {})
    // React cleanup does not run on document reload. A keepalive release can
    // outlive that document; the server lease still bounds crashes or lost IO.
    const forgetDocument = onDocumentClose(() => {
      controller.abort(); clearTimeout(renewal); clearTimeout(inputPoll)
      if (mounting) void release(true)
    })
    // Resolve inert metadata before admitting a listener. Unknown or unsupported
    // profiles keep their fallback and never mount an invisible renderer.
    const request = (async () => {
      const resolved = readResolvedSurface(await api.resource('ui', controller.signal, {operation: 'resolve', source}), source)
      controller.signal.throwIfAborted()
      if (!opened && conversation && resolved.current && resolved.passive) setOpened(true)
      if (resolved.content || !opened || !resolved.current || resolved.format==='input' || publicationUnavailable(resolved.format, formats, api.sameHost)) return resolved
      mounting = api.resource('ui', new AbortController().signal, {operation: 'mount', source, mount})
      try {
        const mounted = readResolvedSurface(await mounting, source)
        if (mounted.format !== resolved.format) throw new Error('The interface format changed during opening.')
        if (mounted.url) {
          const reason = siteUnavailable(mounted.url, api.sameHost)
          if (reason) throw new Error(reason)
        }
        return mounted
      } catch (error) {void release(); throw error}
    })()
    const renew = () => {
      renewal = setTimeout(() => {
        void api.resource('ui', controller.signal, {operation: 'renew', source, mount}).then(() => {
          if (!controller.signal.aborted) renew()
        }).catch(error => {
          if (!controller.signal.aborted) {
            // Lost renewal changes connectivity, not the document already on
            // screen. The server remains the authority for every later action.
            setError(error instanceof Error ? error.message : 'UI connection lost; reopen the interface')
          }
        })
      }, 30000)
    }
    void request.then(result => {
      if (!controller.signal.aborted) {
        const resolved=result
        setValue(resolved)
        if (resolved.format==='input') {
          const poll=()=>{inputPoll=setTimeout(()=>{void api.resource('ui',controller.signal,{operation:'resolve',source}).then(next=>{
            if (!controller.signal.aborted) {const resolved=readResolvedSurface(next, source);setValue(resolved);if (!(resolved.inputResponse ?? resolved.interactionResponse)?.outcome) poll()}
          }).catch(error=>{if(!controller.signal.aborted)setError(error instanceof Error ? error.message : 'Input is unavailable')})},1000)}
          if (!(resolved.inputResponse ?? resolved.interactionResponse)?.outcome) poll()
        } else if (opened && resolved.url) renew()
      }
    }).catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'UI is unavailable') })
    // A late mount receipt must settle before release. Aborting observation
    // cannot cancel an uncertain admission or leak the acknowledged listener.
    return () => { forgetDocument(); controller.abort(); clearTimeout(renewal); clearTimeout(inputPoll); if (mounting) void mounting.finally(() => release()).catch(() => {}) }
  }, [api, source.surface, source.revision, opened, attempt, identity, conversation])
  if(value?.content){
    const parts=value.content.parts.filter((part):part is MediaPart=>!('text' in part))
    return <Gallery parts={parts} onOpen={index=>onOpen?.(parts,index)}/>
  }
  const unavailable = value ? publicationUnavailable(value.format, formats, api.sameHost) : undefined
  const input=value?.format==='input'
  const inactive=historical || value?.current===false
  const inline=conversation && (input || value?.format==='json-render' || value?.format==='a2ui')
  // A workspace owns its viewport and close action; documents in history retain
  // intrinsic height and explicit opening. Both use the same mount and outbox.
  return <View testID="conversation-surface" style={{width: '100%', minWidth: 0, gap: 10, ...(viewport ? {flex:1,minHeight:0} : {}), ...(viewport || inline ? {} : {padding: 12,borderWidth: 1,borderColor: color.border,borderRadius: 12})}}>
    {!viewport && !inline && !input && !value?.url && <Text style={{color: color.ink, fontWeight: '600'}}>{value?.title ?? 'Published interface'}</Text>}
    {!viewport && !inline && !input && !value?.url && !!value?.fallback && <Text selectable style={{color: color.secondary}}>{value.fallback}</Text>}
    {!inline && !input && value?.instanceId && onInstance && <Button label="Open attached agent instance" icon="chatbubble-ellipses-outline" onPress={() => onInstance(value.instanceId!)} />}
    {input && value?.current && !inactive && !inputResponse && !opened && <Button label="Answer question" icon="open-outline" onPress={() => setOpened(true)} />}
    {value?.inputRequest && <View style={inline?{paddingHorizontal:14,paddingVertical:12,borderRadius:18,borderBottomLeftRadius:5,backgroundColor:color.bubbleIn}:undefined}><InputRequestView request={value.inputRequest} answer={value.inputResponse?.answer}
      disabled={!opened || inactive || !outbox || pending.length>0}
      submit={async answer=>{
        try {await bridge({operation:'submit',action:'answer',input:answer,requestId:identity()});setError('')}
        catch(error){setError(error instanceof Error ? error.message : 'Answer delivery is unconfirmed')}
      }} /></View>}
    {value?.interactionRequest && outbox && <View style={inline?{paddingHorizontal:14,paddingVertical:12,borderRadius:18,borderBottomLeftRadius:5,backgroundColor:color.bubbleIn}:undefined}>
      <InteractionView key={source.surface+':'+source.revision+':'+attempt} api={api} request={value.interactionRequest} answer={value.interactionResponse?.answer} draft={dispatch}
        disabled={!opened || inactive || !outbox || pending.length>0}
        submit={async answer=>{await bridge({operation:'submit',action:'answer',input:answer,requestId:identity()});setError('')}} />
    </View>}
    {inputResponse && (!inputResponse.outcome || inputResponse.outcome.status==='completed'
      ? <Text accessibilityLiveRegion="polite" style={{color:color.secondary}}>{inputResponse.outcome ? 'Answer delivered to agent' : 'Delivering answer…'}</Text>
      : <Notice>{inputResponse.outcome.status==='unknown'
        ? 'We could not confirm delivery to the agent. Your answer is saved. Check Activity before sending it again.'
        : 'Your answer was saved, but delivery to the agent failed. Open Activity for the failure details.'}</Notice>)}
    {!!error && <><Notice>{error}</Notice><Button label="Retry interface" onPress={() => setAttempt(value => value + 1)} /></>}
    {!!unavailable && <Text accessibilityRole="alert" style={{color: color.secondary}}>{unavailable}</Text>}
    {value && inactive && <>
      {!value.url && value.snapshot ? <Preview api={api} spec={value.snapshot.spec} renderer={value.snapshot.renderer} />
        : !value.url && !input && inline && <Text selectable style={{color:color.secondary}}>{value.fallback}</Text>}
      <Text style={{color: color.muted}}>{input ? 'This question is closed.' : 'Saved version · controls are inactive.'}</Text>
    </>}
    {pending.map(item => <View key={item.requestId} style={{gap: 4}}>
      <Text selectable style={{color: color.secondary}}>{input ? 'Answer' : item.action}: {item.receipt ? 'refused' in item.receipt ? item.receipt.refused : 'Accepted; inspect result' : 'Delivery unconfirmed'}{!input && ` · ${item.requestId}`}</Text>
      <View style={{flexDirection: 'row', flexWrap: 'wrap'}}>
        <Button label={input ? 'Retry answer delivery' : `Recover action: ${item.action}`} onPress={() => {void recover(item)}} />
        {!!item.receipt && <Button label={`Acknowledge result: ${item.action}`} onPress={() => {void acknowledge(item)}} />}
      </View>
    </View>)}
    {!!result && !input && <Text selectable style={{color: color.ink}}>{result}</Text>}
    {!unavailable && value?.url && !outbox && !error && <Text style={{color: color.secondary}}>Preparing interface…</Text>}
    {/* A document may call its bridge immediately on load. Its scoped durable
        outbox must be ready before executing any of that document's scripts. */}
    {!unavailable && value?.url && outbox && <View style={viewport?{flex:1,minHeight:0}:{height}}><SiteView url={value.url} name={value.title} format={value.format} initial={value.initial} bridge={bridge} onResize={viewport?undefined:setHeight} onReady={onReady} inert={inactive} inline={inline} /></View>}
    {!unavailable && !viewport && value?.current && !inactive && !inputResponse && !(inline && opened) && (!input || opened) && <Button label={input ? 'Hide answer controls'
      : opened ? 'Close interface' : `Open interface: ${value.title}`} icon={opened ? 'close-outline' : 'open-outline'} onPress={() => setOpened(!opened)} />}
  </View>
}
