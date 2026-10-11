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
import {InteractionView} from './interaction.tsx'
import {readResolvedSurface, type ResolvedSurface} from '../../../../server/observations.ts'
import {publicationUnavailable, siteUnavailable} from '../presentation.ts'
import {formats} from '../platform/site-support'
import {readUIReference} from '../ui-reference.ts'
import type {RetainedPart} from '../../../../machine/ports/content.ts'
import {hasKeys, isObject} from '../../../../utils/object.ts'
export type {SurfaceView} from '../../../../server/observations.ts'
export type {InterfaceOffer} from '../../../../server/presentation.ts'

// History is inert. A captured catalog document without callable actions may
// render on replay; arbitrary documents still require an explicit opening.
// This component has no conversation dependency and owns no application state.
export function Surface({api, source, identity, onInstance, onFile, autoOpen, conversation=false, viewport=false}: {api: Api; source: SurfaceReference; identity(): string; onInstance?: ((id: string, kind?: 'instance' | 'execution') => void) | undefined; onFile?: (part: RetainedPart) => void; autoOpen?: () => boolean; conversation?:boolean; viewport?:boolean}) {
  const {color} = useTheme()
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
  const bridge = useCallback(async (command: unknown) => {
    if (isObject(command) && (command.operation === 'conversation_settings' || command.operation === 'configure_conversation')) {
      const write = command.operation === 'configure_conversation'
      if (!hasKeys(command, write ? ['operation', 'version', 'permissions'] : ['operation'])
        || !opened || value?.format !== 'json-render' || !value.current || !machine.current)
        throw new Error('Conversation settings require an opened current catalog interface')
      if (write && (!Number.isSafeInteger(command.version) || Number(command.version) < 0 || !Array.isArray(command.permissions)
        || command.permissions.length > 512 || command.permissions.some(id => typeof id !== 'string' || !id || id.length > 1024)))
        throw new Error('Invalid conversation permission selection')
      const expected = machine.current, signal = AbortSignal.timeout(30000)
      const observed = await api.info(signal)
      const resolved = readResolvedSurface(await api.resource('ui', signal, {operation: 'resolve', source}), source)
      if (machine.current !== expected || observed.machineId !== expected.machineId || observed.generation !== expected.generation
        || !resolved.current || resolved.format !== 'json-render' || !resolved.instanceId || resolved.instanceId !== value.instanceId)
        throw new Error('This settings card no longer belongs to the current conversation')
      return write ? api.configureConversation(resolved.instanceId, Number(command.version), command.permissions as string[], signal, expected)
        : api.conversationSettings(resolved.instanceId, signal)
    }
    if (isObject(command) && command.operation === 'open_reference') {
      if (!hasKeys(command, ['operation', 'reference']) || !opened || value?.format !== 'json-render' || !machine.current)
        throw new Error('Reference navigation requires an opened catalog interface')
      const reference = readUIReference(command.reference), expected = machine.current
      const signal = AbortSignal.timeout(15000)
      const instance = reference.kind === 'instance' ? (await api.instances(signal)).find(item => item.id === reference.id)
        : reference.kind==='execution' ? await api.workspace(reference.id,signal) : undefined
      const observed = await api.info(signal)
      if (machine.current !== expected || observed.machineId !== expected.machineId || observed.generation !== expected.generation)
        throw new Error('This reference belongs to a different machine generation')
      if (reference.kind !== 'file') {
        if (!onInstance) throw new Error('Agent workspaces are unavailable in this view')
        if (!instance) throw new Error('The referenced agent instance is unavailable')
        onInstance(reference.id,reference.kind)
      } else {
        if (!onFile) throw new Error('File previews are unavailable in this view')
        onFile(reference.part)
      }
      return {opened: true}
    }
    if (!outbox) throw new Error('UI action storage is unavailable; nothing was sent')
    try { return await outbox.handle(command) }
    finally { await refresh(outbox) }
  }, [outbox, refresh, api, opened, value?.format, value?.current, value?.instanceId, source, onInstance, onFile])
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
    const release = () => api.resource('ui', new AbortController().signal, {operation: 'unmount', source, mount}).catch(() => {})
    // Resolve inert metadata before admitting a listener. Unknown or unsupported
    // profiles keep their fallback and never mount an invisible renderer.
    const request = (async () => {
      const resolved = readResolvedSurface(await api.resource('ui', controller.signal, {operation: 'resolve', source}), source)
      controller.signal.throwIfAborted()
      if (!opened && conversation && resolved.current && resolved.passive) setOpened(true)
      if (!opened || resolved.format==='input' || publicationUnavailable(resolved.format, formats, api.sameHost)) return resolved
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
            setValue(previous => { if (!previous) return previous; const {url: _, ...retained} = previous; return retained })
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
    return () => { controller.abort(); clearTimeout(renewal); clearTimeout(inputPoll); if (mounting) void mounting.finally(release).catch(() => {}) }
  }, [api, source.surface, source.revision, opened, attempt, identity, conversation])
  const unavailable = value ? publicationUnavailable(value.format, formats, api.sameHost) : undefined
  const input=value?.format==='input'
  const inline=conversation && (input || value?.format==='json-render' || value?.format==='a2ui')
  // A workspace owns its viewport and close action; documents in history retain
  // intrinsic height and explicit opening. Both use the same mount and outbox.
  return <View style={{width: '100%', minWidth: 0, gap: 10, ...(viewport ? {flex:1,minHeight:0} : inline ? {} : {padding: 12,borderWidth: 1,borderColor: color.border,borderRadius: 12})}}>
    {!viewport && !inline && !input && !value?.url && <Text style={{color: color.ink, fontWeight: '600'}}>{value?.title ?? 'Published interface'}</Text>}
    {!viewport && !inline && !input && !value?.url && !!value?.fallback && <Text selectable style={{color: color.secondary}}>{value.fallback}</Text>}
    {!inline && !input && value?.instanceId && onInstance && <Button label="Open attached agent instance" icon="chatbubble-ellipses-outline" onPress={() => onInstance(value.instanceId!)} />}
    {input && value?.current && !inputResponse && !opened && <Button label="Answer question" icon="open-outline" onPress={() => setOpened(true)} />}
    {value?.inputRequest && <View style={inline?{paddingHorizontal:14,paddingVertical:12,borderRadius:18,borderBottomLeftRadius:5,backgroundColor:color.bubbleIn}:undefined}><InputRequestView request={value.inputRequest} answer={value.inputResponse?.answer}
      disabled={!opened || !value.current || !outbox || pending.length>0}
      submit={async answer=>{
        try {await bridge({operation:'submit',action:'answer',input:answer,requestId:identity()});setError('')}
        catch(error){setError(error instanceof Error ? error.message : 'Answer delivery is unconfirmed')}
      }} /></View>}
    {value?.interactionRequest && outbox && <View style={inline?{paddingHorizontal:14,paddingVertical:12,borderRadius:18,borderBottomLeftRadius:5,backgroundColor:color.bubbleIn}:undefined}>
      <InteractionView key={source.surface+':'+source.revision+':'+attempt} api={api} request={value.interactionRequest} answer={value.interactionResponse?.answer} draft={bridge}
        disabled={!opened || !value.current || !outbox || pending.length>0}
        submit={async answer=>{await bridge({operation:'submit',action:'answer',input:answer,requestId:identity()});setError('')}} />
    </View>}
    {inputResponse && <Text style={{color:color.secondary}}>{!inputResponse.outcome ? 'Delivering answer…'
      : inputResponse.outcome.status==='completed' ? 'Answer delivered'
      : inputResponse.outcome.status==='unknown' ? 'Answer delivery is unconfirmed. See Activity.' : 'Answer delivery failed. See Activity.'}</Text>}
    {!!error && <><Text accessibilityRole="alert" style={{color: color.danger}}>{error}</Text><Button label="Retry interface" onPress={() => setAttempt(value => value + 1)} /></>}
    {!!unavailable && <Text accessibilityRole="alert" style={{color: color.secondary}}>{unavailable}</Text>}
    {value && !value.current && <Text style={{color: color.muted}}>{input ? 'This question is closed.' : 'This is a saved version. Open the current view in Tools from Home.'}</Text>}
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
    {!unavailable && value?.url && outbox && <View style={viewport?{flex:1,minHeight:0}:{height}}><SiteView url={value.url} name={value.title} format={value.format} initial={value.initial} bridge={bridge} onResize={viewport?undefined:setHeight} inline={inline} /></View>}
    {!unavailable && !viewport && value?.current && !inputResponse && !(inline && opened) && (!input || opened) && <Button label={input ? 'Hide answer controls'
      : opened ? 'Close interface' : `Open interface: ${value.title}`} icon={opened ? 'close-outline' : 'open-outline'} onPress={() => setOpened(!opened)} />}
  </View>
}
