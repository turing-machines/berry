import {Tabs} from '../ui/tabs.tsx'
import {AreaComment} from '../platform/selection-comment'
import {ToolbarControls} from '../ui/control-density.tsx'
import type {BrowserFrame} from '../platform/contracts.ts'
import { useEffect, useRef, useState } from 'react'
import {AppState, View} from 'react-native'
import {Text, TextInput} from '../ui/text.tsx'
import type { Api } from '../../../shared/api.ts'
import { useStyle } from '../ui/style.tsx'
import { Button } from '../ui/button.tsx'
import { BrowserSurface, embeddedBrowserSupported } from '../platform/browser-surface'
import {readBrowserEvent, type BrowserState} from '../../../../server/presentation.ts'

export function BrowserPane({ api, close, resizing = false, resource = 'browser' }: { api: Api; close(): void; resizing?: boolean; resource?: string }) {
  const { color, scaled, radius } = useStyle()
  const [state, setState] = useState<BrowserState>({type: 'state', embedded: false, active: null, busy: false, model: false, tabs: [] })
  const [frame, setFrame] = useState<BrowserFrame>()
  const [address, setAddress] = useState(''), [error, setError] = useState(''), [connected, setConnected] = useState(false)
  const [size, setSize] = useState({ width: 0, height: 0 }), [retry, setRetry] = useState(0)
  const [foreground, setForeground] = useState(AppState.currentState === 'active')
  const lifetime = useRef<AbortController | undefined>(undefined)
  const queue = useRef(Promise.resolve()), pending = useRef(0), editing = useRef(false)
  const inputEpoch = useRef(0)
  const active = state.tabs.find(tab => tab.id === state.active)
  const unavailable = state.embedded && (!api.sameHost || !embeddedBrowserSupported)
    ? 'This browser view belongs to the machine desktop. Open it in that desktop client.' : undefined
  useEffect(() => {
    const listener = AppState.addEventListener('change', value => setForeground(value === 'active'))
    return () => listener.remove()
  }, [])
  useEffect(() => {
    if (!foreground) return
    const controller = new AbortController()
    lifetime.current = controller
    setConnected(false); setError(''); setFrame(undefined)
    void (async () => {
      for await (const raw of api.observe(resource, controller.signal, true)) {
        const value = readBrowserEvent(raw)
        if (value.type === 'state') { setState(value); setConnected(true) }
        else if (value.type === 'frame') setFrame(value)
        else throw new Error(value.message)
      }
      if (!controller.signal.aborted) throw new Error('Browser view disconnected')
    })().catch(error => { if (!controller.signal.aborted) { setConnected(false); setError(error instanceof Error ? error.message : 'Browser view failed') } })
    return () => { controller.abort(); lifetime.current = undefined }
  }, [api, resource, retry, foreground])
  useEffect(() => { if (!editing.current) setAddress(active?.url === 'about:blank' ? '' : active?.url ?? '') }, [active?.url, active?.id])
  const send = (command: Record<string, string | number>) => {
    const controller = lifetime.current
    if (!controller || controller.signal.aborted || !connected || unavailable) return
    if (pending.current >= 64) { setError('Browser input queue is full. Wait for the current input to finish.'); return }
    pending.current++
    const epoch = inputEpoch.current
    queue.current = queue.current.then(async () => {
      controller.signal.throwIfAborted()
      if (epoch !== inputEpoch.current) return
      await api.resource(resource, controller.signal, command)
      if (!controller.signal.aborted) setError('')
    }).catch(error => { inputEpoch.current++; resized.current = ''; if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'Browser input failed') })
      .finally(() => { pending.current-- })
  }
  const viewport = { width: Math.max(320, Math.min(1920, size.width)), height: Math.max(240, Math.min(1440, size.height)) }
  const resized = useRef('')
  useEffect(() => {
    if (state.embedded || !connected || !state.active || state.busy || !size.width) return
    const key = `${state.active}:${viewport.width}:${viewport.height}:${retry}`
    if (resized.current === key) return
    const timer = setTimeout(() => { resized.current = key; send({ action: 'resize', pageId: state.active!, ...viewport }) }, 150)
    return () => clearTimeout(timer)
  }, [connected, state.embedded, state.active, state.busy, viewport.width, viewport.height, retry])
  const navigate = () => {
    const text = address.trim()
    if (!text) return
    editing.current = false
    send({ action: 'navigate', url: /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}` })
  }
  const disabled = !connected || state.model || !!unavailable
  const status = state.busy ? 'Working…' : connected ? 'Shared with Berry' : 'Connecting…'
  // The browser's pages are tabs of the dock's one tab workspace.
  return <View style={{ flex: 1, minHeight: 0, backgroundColor: color.surface }}>
    <AreaComment>{area => <Tabs label="Browser tabs" disabled={disabled} selected={state.active ?? undefined} select={id => send({ action: 'select', pageId: id })} close={id => send({ action: 'close', pageId: id })}
      tabs={state.tabs.map((tab, index) => ({ id: tab.id, title: tab.title || `Tab ${index + 1}`, icon: 'globe', description: tab.url, closable: true }))}
      overlay={area.overlay} trailing={<>
        {!!active && area.tool}
        <Button label="New browser tab" icon="add" compact disabled={disabled} onPress={() => send({ action: 'new' })} />
        <Button label="Close browser dock" icon="close" compact onPress={close} />
      </>}>
    <ToolbarControls><View style={{ flexDirection: 'row', alignItems: 'center', padding: scaled(4), gap: scaled(2), borderBottomWidth: 1, borderColor: color.border }}>
      <Button label="Browser back" icon="back" compact disabled={disabled || !active} onPress={() => send({ action: 'back', pageId: active!.id })} />
      <Button label="Browser forward" icon="forward" compact disabled={disabled || !active} onPress={() => send({ action: 'forward', pageId: active!.id })} />
      <Button label="Reload page" icon="reload" compact disabled={disabled || !active} onPress={() => send({ action: 'reload', pageId: active!.id })} />
      <TextInput accessibilityLabel="Browser address" value={address} onChangeText={setAddress} onFocus={() => { editing.current = true }} onBlur={() => { editing.current = false }}
        onSubmitEditing={navigate} autoCorrect={false} autoCapitalize="none" selectTextOnFocus
        style={{ flex: 1, minWidth: 0, backgroundColor: color.ground, color: color.ink, borderRadius: radius(6), paddingHorizontal: scaled(8), paddingVertical: scaled(5), fontSize: scaled(12) }} />
      <Button label="Open address" icon="send" compact disabled={disabled || !address.trim()} onPress={navigate} />
      <Text accessibilityLiveRegion="polite" numberOfLines={1} style={{ color: color.muted, fontSize: scaled(11), paddingHorizontal: scaled(4) }}>{status}</Text>
    </View></ToolbarControls>
    {!!error && <View style={{ padding: scaled(10), backgroundColor: color.notice, gap: scaled(5) }}><Text accessibilityRole="alert" style={{ color: color.noticeInk, fontSize: scaled(12) }}>{error}</Text>
      {!connected && <Button label="Reconnect browser" onPress={() => setRetry(value => value + 1)} />}</View>}
    <View style={{ flex: 1, minHeight: 0 }}>
      {unavailable ? <Text accessibilityRole="alert" style={{padding:scaled(20),color:color.secondary}}>{unavailable}</Text> : <BrowserSurface frame={frame?.pageId === state.active ? frame : undefined}
        embedded={!!state.embedded} visible={connected && foreground && !!active && !resizing} still={area.active}
        disabled={disabled || frame?.width !== viewport.width || frame?.height !== viewport.height}
        send={send} resize={(width, height) => setSize(previous => previous.width === width && previous.height === height ? previous : { width, height })} />}
      {!active && <View pointerEvents="none" style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', padding: scaled(28), backgroundColor: color.surface }}>
        <Text style={{ color: color.muted, textAlign: 'center', fontSize: scaled(13) }}>Enter an address or ask Berry to open a page.</Text>
      </View>}
    </View>
    </Tabs>}</AreaComment>
  </View>
}
