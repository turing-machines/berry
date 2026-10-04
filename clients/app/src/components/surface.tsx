import type {Json} from '../../../../machine/memory/value.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Text, View } from 'react-native'
import type { SurfaceReference } from '../../../../machine/ui/content.ts'
import type { Api } from '../../../shared/api.ts'
import { SiteView } from '../platform/site'
import { useTheme } from '../theme.tsx'
import { Button } from './button.tsx'
import { UIOutbox, type UIRequest } from '../ui-outbox.ts'
import { uiStorage } from '../platform/ui-storage'
import {InputRequestView} from './input-request.tsx'
import type {InputRequest, InputAnswer} from '../../../../machine/ui/input.ts'

export type SurfaceView = SurfaceReference & {title: string; fallback: string; active: boolean; format: string; instanceId?: string}
export type InterfaceOffer = {root: string; name: string; title: string; fallback: string; target?: string; scope?: 'instance'; instanceId?: string; available: boolean; reason?: string; selection?: {id: string; root: string; version: number}}
type Resolved = SurfaceView & {current: boolean; url?: string; initial?: Json; inputRequest?:InputRequest;
  inputResponse?:{answer:InputAnswer;outcome:null|{status:string;content:Json}}}

// History is inert. Fresh output may claim one automatic opening from its host.
// This component has no conversation dependency and owns no application state.
export function Surface({api, source, identity, onInstance, autoOpen, conversation=false, viewport=false}: {api: Api; source: SurfaceReference; identity(): string; onInstance?: (id: string) => void; autoOpen?: () => boolean; conversation?:boolean; viewport?:boolean}) {
  const {color} = useTheme()
  const [opened, setOpened] = useState(false)
  const [height, setHeight] = useState(180)
  useEffect(() => {if (autoOpen?.()) setOpened(true)}, [autoOpen])
  const [value, setValue] = useState<Resolved>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [outbox, setOutbox] = useState<UIOutbox>()
  const current = useRef<UIOutbox | undefined>(undefined)
  const [pending, setPending] = useState<UIRequest[]>([])
  const [result, setResult] = useState('')
  const acknowledging=useRef(new Set<string>())
  useEffect(() => {
    const controller = new AbortController()
    current.current = undefined
    setOutbox(undefined); setPending([]); setResult('')
    void api.info(controller.signal).then(async info => {
      const box = new UIOutbox(uiStorage, {machineId: info.machineId, generation: info.generation, source},
        command => api.resource('ui', new AbortController().signal, command))
      const items = await box.list()
      if (!controller.signal.aborted) {current.current = box; setOutbox(box); setPending(items)}
    }).catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'UI action storage unavailable') })
    return () => {controller.abort(); current.current = undefined}
  }, [api, source.surface, source.revision, attempt])
  const refresh = useCallback(async (box: UIOutbox) => {
    try { const items = await box.list(); if (current.current === box) setPending(items) }
    catch (error) { if (current.current === box) setError(error instanceof Error ? error.message : 'UI storage unavailable') }
  }, [])
  const bridge = useCallback(async (command: unknown) => {
    if (!outbox) throw new Error('UI action storage is unavailable; nothing was sent')
    try { return await outbox.handle(command) }
    finally { await refresh(outbox) }
  }, [outbox, refresh])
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
    if (!outbox || !value?.inputResponse?.outcome) return
    for (const item of pending) {
      if (!item.receipt || 'refused' in item.receipt || acknowledging.current.has(item.requestId)) continue
      acknowledging.current.add(item.requestId)
      void outbox.acknowledge(item.requestId).then(()=>refresh(outbox)).catch(error=>{
        if(current.current===outbox)setError(error instanceof Error ? error.message : 'Result is unconfirmed')
      }).finally(()=>acknowledging.current.delete(item.requestId))
    }
  },[outbox,value?.inputResponse?.outcome,pending,refresh])
  useEffect(() => {
    const mount = identity()
    const controller = new AbortController()
    let renewal: ReturnType<typeof setTimeout> | undefined
    let inputPoll: ReturnType<typeof setTimeout> | undefined
    setValue(previous => {
      if (previous?.surface !== source.surface || previous.revision !== source.revision) return undefined
      const {url: _, ...retained} = previous
      return retained
    }); setError('')
    const release = () => api.resource('ui', new AbortController().signal, {operation: 'unmount', source, mount}).catch(() => {})
    // Let mount acknowledgement settle before releasing it, even if this view
    // disappeared meanwhile. Cancelling observation must not orphan its listener.
    const request = api.resource('ui', opened ? new AbortController().signal : controller.signal,
      {operation: opened ? 'mount' : 'resolve', source, ...(opened ? {mount} : {})})
    const renew = () => {
      renewal = setTimeout(() => {
        void api.resource('ui', controller.signal, {operation: 'renew', source, mount}).then(() => {
          if (!controller.signal.aborted) renew()
        }).catch(error => {
          if (!controller.signal.aborted) {
            setValue(previous => { if (!previous) return previous; const {url: _, ...retained} = previous; return retained })
            setError(error instanceof Error ? error.message : 'UI connection lost; reopen the interface')
          }
        })
      }, 30000)
    }
    void request.then(result => {
      if (!controller.signal.aborted) {
        const resolved=result as Resolved
        setValue(resolved)
        if (resolved.inputRequest) {
          const poll=()=>{inputPoll=setTimeout(()=>{void api.resource('ui',controller.signal,{operation:'resolve',source}).then(next=>{
            if (!controller.signal.aborted) {setValue(next as Resolved);if (!(next as Resolved).inputResponse?.outcome) poll()}
          }).catch(error=>{if(!controller.signal.aborted)setError(error instanceof Error ? error.message : 'Input is unavailable')})},1000)}
          if (!resolved.inputResponse?.outcome) poll()
        } else if (opened) renew()
      }
    }).catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'UI is unavailable') })
    return () => { controller.abort(); clearTimeout(renewal); clearTimeout(inputPoll); if (opened) void request.finally(release).catch(() => {}) }
  }, [api, source.surface, source.revision, opened, attempt, identity])
  const inline=conversation && (!!value?.inputRequest || value?.format==='json-render' || value?.format==='a2ui')
  // A workspace owns its viewport and close action; documents in history retain
  // intrinsic height and explicit opening. Both use the same mount and outbox.
  return <View style={{width: '100%', minWidth: 0, gap: 10, ...(viewport ? {flex:1,minHeight:0} : inline ? {} : {padding: 12,borderWidth: 1,borderColor: color.border,borderRadius: 12})}}>
    {!viewport && !inline && !value?.inputRequest && !value?.url && <Text style={{color: color.ink, fontWeight: '600'}}>{value?.title ?? 'Published interface'}</Text>}
    {!viewport && !inline && !value?.inputRequest && !value?.url && !!value?.fallback && <Text selectable style={{color: color.secondary}}>{value.fallback}</Text>}
    {!value?.inputRequest && value?.instanceId && onInstance && <Button label="Open attached agent instance" icon="chatbubble-ellipses-outline" onPress={() => onInstance(value.instanceId!)} />}
    {value?.inputRequest && <View style={inline?{paddingHorizontal:14,paddingVertical:12,borderRadius:18,borderBottomLeftRadius:5,backgroundColor:color.bubbleIn}:undefined}><InputRequestView request={value.inputRequest} answer={value.inputResponse?.answer}
      disabled={!opened || !value.current || !outbox || pending.length>0}
      submit={async answer=>{
        try {await bridge({operation:'submit',action:'answer',input:answer,requestId:identity()});setError('')}
        catch(error){setError(error instanceof Error ? error.message : 'Answer delivery is unconfirmed')}
      }} /></View>}
    {value?.inputResponse && <Text style={{color:color.secondary}}>{!value.inputResponse.outcome ? 'Delivering answer…'
      : value.inputResponse.outcome.status==='completed' ? 'Answer delivered'
      : value.inputResponse.outcome.status==='unknown' ? 'Answer delivery is unconfirmed. See Activity.' : 'Answer delivery failed. See Activity.'}</Text>}
    {!!error && <><Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text><Button label="Retry interface" onPress={() => setAttempt(value => value + 1)} /></>}
    {value && !value.current && <Text style={{color: color.muted}}>{value.inputRequest ? 'This question is closed.' : 'This is a saved version. Open the current view in My work, under Apps & tools.'}</Text>}
    {pending.map(item => <View key={item.requestId} style={{gap: 4}}>
      <Text selectable style={{color: color.secondary}}>{value?.inputRequest ? 'Answer' : item.action}: {item.receipt ? 'refused' in item.receipt ? item.receipt.refused : 'Accepted; inspect result' : 'Delivery unconfirmed'}{!value?.inputRequest && ` · ${item.requestId}`}</Text>
      <View style={{flexDirection: 'row', flexWrap: 'wrap'}}>
        <Button label={value?.inputRequest ? 'Retry answer delivery' : `Recover action: ${item.action}`} onPress={() => {void recover(item)}} />
        {!!item.receipt && <Button label={`Acknowledge result: ${item.action}`} onPress={() => {void acknowledge(item)}} />}
      </View>
    </View>)}
    {!!result && !value?.inputRequest && <Text selectable style={{color: color.ink}}>{result}</Text>}
    {value?.url && <View style={viewport?{flex:1,minHeight:0}:{height}}><SiteView url={value.url} name={value.title} format={value.format} initial={value.initial} bridge={bridge} onResize={viewport?undefined:setHeight} inline={inline} /></View>}
    {!viewport && value?.current && !value.inputResponse && !(inline && opened) && <Button label={value.inputRequest ? opened ? 'Hide answer controls' : 'Answer question'
      : opened ? 'Close interface' : `Open interface: ${value.title}`} icon={opened ? 'close-outline' : 'open-outline'} onPress={() => setOpened(!opened)} />}
  </View>
}
