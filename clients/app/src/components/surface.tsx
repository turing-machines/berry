import {Gallery,type MediaPart} from './attachments.tsx'
import {isMediaPart} from '../../../../machine/ports/content.ts'
import {Notice} from '../ui/notice.tsx'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type { PresentedSurface, SurfaceReference } from '../../../../machine/ui/content.ts'
import type { Api } from '../../../shared/api.ts'
import { SiteView } from '../platform/site'
import {Preview} from '../platform/preview'
import {onDocumentClose} from '../platform/document-lifetime'
import { useStyle } from '../ui/style.tsx'
import {useEmbeddedHeight} from '../embedded-height.ts'
import { Button } from '../ui/button.tsx'
import { UIOutbox, type UIRequest } from '../ui-outbox.ts'
import { uiStorage } from '../platform/ui-storage'
import {InputRequestView} from './input-request.tsx'
import {InteractionView} from './interaction.tsx'
import {readResolvedSurface, type ResolvedSurface} from '../../../../server/observations.ts'
import {publicationUnavailable, siteUnavailable} from '../presentation.ts'
import {formats} from '../platform/site-support'
import {catalogAction} from '../ui-catalog-actions.ts'
import type {OpenedReference} from '../ui-reference.ts'
import {ReferenceChip} from '../ui/reference-chip.tsx'
import {CollectionIcon} from '../ui/collection.tsx'
import {AgentChip} from './agent-icon.tsx'
import type {Icon} from '../../../../machine/icon.ts'
import {isObject} from '../../../../utils/object.ts'
export type {SurfaceView} from '../../../../server/observations.ts'
export type {InterfaceOffer} from '../../../../server/presentation.ts'

// History is inert. A captured catalog document without callable actions may
// render on replay; arbitrary documents still require an explicit opening.
// This component has no conversation dependency and owns no application state.
export function Surface({api, source: presented, identity, onReference, onOpen, onPresent, owner, autoOpen, onReady, conversation=false, viewport=false, historical=false}: {api: Api; source: PresentedSurface; identity(): string; onReference?: ((reference: OpenedReference) => void) | undefined; onOpen?: (parts:readonly MediaPart[],index:number) => void
  onPresent?: ((title: string) => void) | undefined; owner?: Readonly<{title: string; icons?: readonly Icon[] | undefined; open(): void}> | undefined
  autoOpen?: () => boolean; onReady?:(()=>void)|undefined; conversation?:boolean; viewport?:boolean; historical?:boolean}) {
  const style = useStyle(), {color, scaled, radius, font} = style
  // The machine knows a surface by its reference alone; a presented format only places it.
  const source = useMemo<SurfaceReference>(() => ({surface: presented.surface, revision: presented.revision}), [presented.surface, presented.revision])
  const [opened, setOpened] = useState(false)
  const [height, setHeight] = useEmbeddedHeight('surface:' + source.surface + '/' + source.revision, 180)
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
    const catalog = catalogAction(command, {api, source, opened, value, machine: machine.current, current: () => machine.current, onReference, onFile})
    return catalog ?? dispatch(command)
  }, [dispatch, api, opened, value?.format, value?.current, source, onReference, onFile, historical])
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
  // Reading a publication lasts as long as its revision is shown. Opening and
  // closing only mount and release a renderer; they never interrupt the read.
  useEffect(() => {
    const controller = new AbortController()
    let inputPoll: ReturnType<typeof setTimeout> | undefined
    setValue(undefined); setError('')
    const fail = (error: unknown) => {if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'UI is unavailable')}
    // Resolve inert metadata before admitting a listener. Unknown or unsupported
    // profiles keep their fallback and never mount an invisible renderer.
    const read = async () => {
      const resolved = readResolvedSurface(await api.resource('ui', controller.signal, {operation: 'resolve', source}), source)
      if (controller.signal.aborted) return
      setValue(previous => previous?.url ? {...resolved, url: previous.url, ...(previous.initial === undefined ? {} : {initial: previous.initial})} : resolved)
      if (conversation && resolved.current && resolved.passive) setOpened(true)
      // A question follows its answer until the delivery outcome is known.
      if (resolved.format === 'input' && !(resolved.inputResponse ?? resolved.interactionResponse)?.outcome)
        inputPoll = setTimeout(() => {void read().catch(fail)}, 1000)
    }
    void read().catch(fail)
    const forgetDocument = onDocumentClose(() => {controller.abort(); clearTimeout(inputPoll)})
    return () => {forgetDocument(); controller.abort(); clearTimeout(inputPoll)}
  }, [api, source.surface, source.revision, attempt, conversation])
  const format = value?.format
  const mountable = !!value && !value.content && value.current && format !== 'input' && !publicationUnavailable(value.format, formats, api.sameHost)
  useEffect(() => {
    if (!opened || !mountable) return
    const mount = identity()
    const controller = new AbortController()
    let renewal: ReturnType<typeof setTimeout> | undefined
    const release = (keepalive = false) => api.resource('ui', new AbortController().signal, {operation: 'unmount', source, mount}, {keepalive}).catch(() => {})
    const mounting = api.resource('ui', new AbortController().signal, {operation: 'mount', source, mount})
    // React cleanup does not run on document reload. A keepalive release can
    // outlive that document; the server lease still bounds crashes or lost IO.
    const forgetDocument = onDocumentClose(() => {controller.abort(); clearTimeout(renewal); void release(true)})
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
    void mounting.then(result => {
      const mounted = readResolvedSurface(result, source)
      if (mounted.format !== format) throw new Error('The interface format changed during opening.')
      const reason = mounted.url ? siteUnavailable(mounted.url, api.sameHost) : undefined
      if (reason) throw new Error(reason)
      if (controller.signal.aborted) return
      setValue(mounted)
      if (mounted.url) renew()
    }).catch(error => {void release(); if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'UI is unavailable')})
    // A late mount receipt must settle before release. Aborting observation
    // cannot cancel an uncertain admission or leak the acknowledged listener.
    return () => {
      forgetDocument(); controller.abort(); clearTimeout(renewal)
      void mounting.finally(() => release()).catch(() => {})
      setValue(previous => {
        if (!previous?.url) return previous
        const {url: _, initial: __, ...retained} = previous
        return retained
      })
    }
  }, [api, source.surface, source.revision, opened, mountable, format, attempt, identity])
  if(value?.content){
    const parts=value.content.parts.filter(isMediaPart)
    return <Gallery parts={parts} onOpen={index=>onOpen?.(parts,index)}/>
  }
  const unavailable = value ? publicationUnavailable(value.format, formats, api.sameHost) : undefined
  const input=value?.format==='input'
  const inactive=historical || value?.current===false
  const inline=conversation && (input || value?.format==='json-render' || value?.format==='a2ui')
  // A conversation shows a publication as its content, without host chrome.
  // One that is not open there is one card: inline content opens in place, a
  // document beside the conversation in the side panel. A workspace owns its
  // viewport and close action. All share one mount and outbox.
  const closed=!unavailable && !viewport && !input && !!value?.current && !inactive && !opened
  const beside=!!onPresent && !inline
  return <View testID="conversation-surface" style={{width: '100%', minWidth: 0, gap: scaled(10), ...(viewport ? {flex:1,minHeight:0} : {}), ...(viewport || conversation ? {} : {padding: scaled(12),borderWidth: 1,borderColor: color.border,borderRadius: radius(12)})}}>
    {!conversation && !viewport && !input && !value?.url && <Text style={{color: color.ink, fontWeight: font.weight.semibold}}>{value?.title ?? 'Saved view'}</Text>}
    {!conversation && !viewport && !input && !value?.url && !!value?.fallback && <Text selectable style={{color: color.secondary}}>{value.fallback}</Text>}
    {owner && <AgentChip title={owner.title} icons={owner.icons} onPress={owner.open} />}
    {conversation && closed && value && <View style={{maxWidth: scaled(420)}}><ReferenceChip look={style} title={value.title} detail={value.fallback} testID="surface-chip"
      hint={beside ? 'Opens in the side panel' : 'Shows it here'} icon={<CollectionIcon icon="interface" />}
      onOpen={() => {if (beside) onPresent?.(value.title); else setOpened(true)}} /></View>}
    {value?.inputRequest && <InputRequestView request={value.inputRequest} answer={value.inputResponse?.answer}
      disabled={inactive || !outbox || pending.length>0}
      submit={async answer=>{
        let receipt
        try {receipt=await bridge({operation:'submit',action:'answer',input:answer,requestId:identity()});setError('')}
        catch(error){setError(error instanceof Error ? error.message : 'Answer delivery is unconfirmed');throw error}
        // A refused answer leaves the question open; its outbox entry says why.
        if(isObject(receipt) && 'refused' in receipt)throw new Error('The answer was refused')
      }} />}
    {value?.interactionRequest && outbox && <InteractionView key={source.surface+':'+source.revision+':'+attempt} api={api} request={value.interactionRequest} answer={value.interactionResponse?.answer} draft={dispatch}
      disabled={inactive || !outbox || pending.length>0}
      submit={async answer=>{await bridge({operation:'submit',action:'answer',input:answer,requestId:identity()});setError('')}} />}
    {inputResponse?.outcome && inputResponse.outcome.status!=='completed' && <Notice>{inputResponse.outcome.status==='unknown'
      ? 'We could not confirm delivery to the agent. Your answer is saved. Check Activity before sending it again.'
      : 'Your answer was saved, but delivery to the agent failed. Open Activity for the failure details.'}</Notice>}
    {/* A conversation is a record: an interface it cannot show again stays
        quiet there, with its fallback; a workspace view offers a retry. */}
    {!!error && (conversation ? !!value?.fallback && <Text selectable style={{color: color.secondary}}>{value.fallback}</Text>
      : <><Notice>{error}</Notice><Button label="Retry interface" onPress={() => setAttempt(value => value + 1)} /></>)}
    {!!unavailable && <Text accessibilityRole="alert" style={{color: color.secondary}}>{unavailable}</Text>}
    {value && inactive && <>
      {!value.url && value.snapshot ? <Preview api={api} spec={value.snapshot.spec} renderer={value.snapshot.renderer} />
        : !value.url && !input && inline && <Text selectable style={{color:color.secondary}}>{value.fallback}</Text>}
      {!inputResponse && <Text style={{color: color.muted}}>{input ? 'This question is closed.' : 'Saved version · controls are inactive.'}</Text>}
    </>}
    {/* An accepted answer is acknowledged when its outcome arrives; only an
        unconfirmed or refused one needs the person. */}
    {pending.filter(item => !input || !item.receipt || 'refused' in item.receipt).map(item => <View key={item.requestId} style={{gap: scaled(4)}}>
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
    {!unavailable && value?.url && outbox && <View style={viewport?{flex:1,minHeight:0}:conversation && !inline?{height,borderRadius:radius(18),borderBottomLeftRadius:radius(5),overflow:'hidden'}:{height}}>
      <SiteView url={value.url} name={value.title} format={value.format} initial={value.initial} bridge={bridge} onResize={viewport?undefined:setHeight} onReady={onReady} inert={inactive} inline={inline} /></View>}
    {!conversation && closed && value && <Button label={`Open ${value.title}`} icon="external" onPress={() => setOpened(true)} />}
    {!conversation && !viewport && !input && !unavailable && opened && value?.current && !inactive && <Button label={`Close ${value.title}`} icon="close" onPress={() => setOpened(false)} />}
  </View>
}
