import type {BrowserFrame} from '../platform/contracts.ts'
import { useEffect, useRef, useState } from 'react'
import { AppState, Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import type { Api } from '../../../shared/api.ts'
import { useTheme } from '../ui/theme.tsx'
import { Button } from '../ui/button.tsx'
import { BrowserSurface, embeddedBrowserSupported } from '../platform/browser-surface'
import {readBrowserEvent, type BrowserState} from '../../../../server/presentation.ts'

export function BrowserPane({ api, close, resizing = false, resource = 'browser' }: { api: Api; close(): void; resizing?: boolean; resource?: string }) {
  const { color } = useTheme()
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
  return <View style={{ flex: 1, minHeight: 0, backgroundColor: color.surface }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 12, paddingVertical: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}><Text style={{ color: color.ink, fontWeight: '600' }}>Browser</Text>
        <Text style={{ color: color.muted, fontSize: 11 }}>{state.busy ? 'Working…' : connected ? 'Shared with Berry' : 'Connecting…'}</Text></View>
      <Button label="Close browser dock" icon="close" compact onPress={close} />
    </View>
    <View style={{ flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderColor: color.border }}>
      <ScrollView horizontal style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 8, gap: 4 }}>
        {state.tabs.map((tab, index) => <View key={tab.id} style={{ flexDirection: 'row', alignItems: 'center', maxWidth: 200, borderRadius: 8, backgroundColor: tab.id === state.active ? color.ground : 'transparent' }}>
          <Pressable accessibilityRole="button" accessibilityLabel={tab.title || `Tab ${index + 1}`} accessibilityState={{ selected: tab.id === state.active, disabled }} disabled={disabled}
            onPress={() => send({ action: 'select', pageId: tab.id })} style={{ flexShrink: 1, padding: 10 }}>
            <Text numberOfLines={1} style={{ color: tab.id === state.active ? color.accent : color.secondary, fontSize: 12 }}>{tab.title || `Tab ${index + 1}`}</Text>
          </Pressable>
          <Button label={`Close tab ${index + 1}`} icon="close" compact disabled={disabled} onPress={() => send({ action: 'close', pageId: tab.id })} />
        </View>)}
      </ScrollView>
      <Button label="New browser tab" icon="add" compact disabled={disabled} onPress={() => send({ action: 'new' })} />
    </View>
    <View style={{ flexDirection: 'row', alignItems: 'center', padding: 6, gap: 2, borderBottomWidth: 1, borderColor: color.border }}>
      <Button label="Browser back" icon="arrow-back" compact disabled={disabled || !active} onPress={() => send({ action: 'back', pageId: active!.id })} />
      <Button label="Browser forward" icon="arrow-forward" compact disabled={disabled || !active} onPress={() => send({ action: 'forward', pageId: active!.id })} />
      <Button label="Reload page" icon="reload" compact disabled={disabled || !active} onPress={() => send({ action: 'reload', pageId: active!.id })} />
      <TextInput accessibilityLabel="Browser address" value={address} onChangeText={setAddress} onFocus={() => { editing.current = true }} onBlur={() => { editing.current = false }}
        onSubmitEditing={navigate} autoCorrect={false} autoCapitalize="none" selectTextOnFocus style={{ flex: 1, minWidth: 0, backgroundColor: color.ground, color: color.ink, borderRadius: 8, padding: 9, fontSize: 12 }} />
      <Button label="Open address" icon="arrow-up" compact disabled={disabled || !address.trim()} onPress={navigate} />
    </View>
    {!!error && <View style={{ padding: 10, backgroundColor: color.notice, gap: 5 }}><Text accessibilityRole="alert" style={{ color: color.noticeInk, fontSize: 12 }}>{error}</Text>
      {!connected && <Button label="Reconnect browser" onPress={() => setRetry(value => value + 1)} />}</View>}
    <View style={{ flex: 1, minHeight: 0 }}>
      {unavailable ? <Text accessibilityRole="alert" style={{padding:20,color:color.secondary}}>{unavailable}</Text> : <BrowserSurface frame={frame?.pageId === state.active ? frame : undefined}
        embedded={!!state.embedded} visible={connected && foreground && !!active && !resizing}
        disabled={disabled || frame?.width !== viewport.width || frame?.height !== viewport.height}
        send={send} resize={(width, height) => setSize(previous => previous.width === width && previous.height === height ? previous : { width, height })} />}
      {!active && <View pointerEvents="none" style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', padding: 28, backgroundColor: color.surface }}>
        <Text style={{ color: color.muted, textAlign: 'center', fontSize: 13 }}>Enter an address or ask Berry to open a page.</Text>
      </View>}
    </View>
  </View>
}
