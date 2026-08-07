import { StatusBar } from 'expo-status-bar'
import * as ImagePicker from 'expo-image-picker'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native'

import { BerryApi, isObject, type Block, type Head, type JsonValue, type LlmConfig, type MessagePart } from './src/api'

const serverUrl = process.env.EXPO_PUBLIC_BERRY_URL ?? 'http://127.0.0.1:8787'
const serverToken = process.env.EXPO_PUBLIC_BERRY_TOKEN
const rootName = process.env.EXPO_PUBLIC_BERRY_HEAD ?? 'root'

type ViewMode = 'messages' | 'all'
type Bubble = Readonly<{ kind: 'message'; id: string; role: 'user' | 'assistant'; parts: readonly ViewPart[] }>
type PendingBubble = Bubble & Readonly<{ source: string | undefined }>
type TraceItem = Readonly<{
  kind: 'trace'
  id: string
  label: string
  meta: string
  value: JsonValue
  status?: string
}>
type FeedItem = Bubble | TraceItem
type ViewPart =
  | Readonly<{ kind: 'text'; text: string }>
  | Readonly<{ kind: 'json'; value: JsonValue }>
  | Readonly<{ kind: 'image'; blob: string }>
  | Readonly<{ kind: 'local_image'; uri: string }>
  | Readonly<{ kind: 'block'; block: string }>

export default function App() {
  const api = useMemo(() => new BerryApi(serverUrl, serverToken), [])
  const [head, setHead] = useState<Head>()
  const [config, setConfig] = useState<LlmConfig>()
  const [blocks, setBlocks] = useState<readonly Block[]>([])
  const [linked, setLinked] = useState<ReadonlyMap<string, Block>>(new Map())
  const [pending, setPending] = useState<readonly PendingBubble[]>([])
  const [transient, setTransient] = useState('')
  const [activity, setActivity] = useState<string>()
  const [activeSource, setActiveSource] = useState<string>()
  const [viewMode, setViewMode] = useState<ViewMode>('messages')
  const [draft, setDraft] = useState('')
  const [sending, setSending] = useState(false)
  const [online, setOnline] = useState(false)
  const [error, setError] = useState<string>()
  const scroll = useRef<ScrollView>(null)
  const followsTail = useRef(true)
  const scrollOffset = useRef(0)
  const placedInitialTail = useRef(false)
  const pendingSequence = useRef(0)

  useEffect(() => {
    const controller = new AbortController()
    let cursor: Head | undefined
    const run = async (): Promise<void> => {
      while (!controller.signal.aborted) {
        try {
          const result = await api.sync(rootName, cursor, cursor === undefined ? 0 : 25_000, controller.signal)
          cursor = result.head
          setHead(result.head)
          setConfig(result.config)
          setOnline(true)
          setError(undefined)
          if (result.blocks.length > 0) {
            setBlocks((prior) => mergeBlocks(prior, result.blocks))
            if (result.blocks.some(isAssistant)) {
              setTransient('')
              setActivity(undefined)
            }
          }
        } catch (cause) {
          if (controller.signal.aborted) return
          setOnline(false)
          setError(message(cause))
          await pause(1_000)
        }
      }
    }
    void run()
    return () => controller.abort()
  }, [api])

  useEffect(() => {
    const controller = new AbortController()
    let cursor: number | undefined
    const run = async (): Promise<void> => {
      while (!controller.signal.aborted) {
        try {
          const result = await api.events(rootName, cursor, cursor === undefined ? 0 : 25_000, controller.signal)
          cursor = Math.max(cursor ?? 0, result.cursor)
          for (const record of result.events) {
            const event = record.event
            if (isObject(event) && event.kind === 'text' && typeof event.text === 'string') {
              setTransient((prior) => prior + event.text)
              setActivity('Generating response')
            }
            if (isObject(event) && event.kind === 'tool_start' && typeof event.name === 'string') {
              setActivity(`Preparing ${event.name}`)
            }
            if (isObject(event) && event.kind === 'media') setActivity('Generating media')
            if (isObject(event) && event.kind === 'status' && typeof event.status === 'string') {
              if (event.status === 'thinking') {
                setTransient('')
                setActivity('Thinking')
              }
              if (event.status === 'tool') setActivity(typeof event.tool === 'string' ? `Running ${event.tool}` : 'Running tool')
              if (event.status === 'idle') {
                setActivity(undefined)
                setActiveSource(undefined)
              }
            }
            if (isObject(event) && event.kind === 'fault' && isObject(event.fault) && typeof event.fault.code === 'string') {
              setError(event.fault.code)
              setTransient('')
              setActivity(undefined)
              setActiveSource(undefined)
            }
          }
        } catch {
          if (!controller.signal.aborted) await pause(1_000)
        }
      }
    }
    void run()
    return () => controller.abort()
  }, [api])

  useEffect(() => {
    const controller = new AbortController()
    const ids = new Set<string>()
    for (const block of [...blocks, ...linked.values()]) {
      for (const part of contentParts(block)) if (part.kind === 'block' && !linked.has(part.block)) ids.add(part.block)
    }
    for (const input of head?.inputQueue ?? []) if (!linked.has(input)) ids.add(input)
    if (ids.size === 0) return () => controller.abort()
    void Promise.all([...ids].map((id) => api.block(id, controller.signal)))
      .then((loaded) => setLinked((prior) => new Map([...prior, ...loaded.map((block) => [block.id, block] as const)])))
      .catch((cause) => {
        if (!controller.signal.aborted) setError(message(cause))
      })
    return () => controller.abort()
  }, [api, blocks, head, linked])

  const items = useMemo<readonly FeedItem[]>(() => {
    const local = new Set(pending.flatMap((bubble) => bubble.source === undefined ? [] : [bubble.source]))
    const queued = (head?.inputQueue ?? []).flatMap((source): readonly Bubble[] => {
      if (local.has(source) || isProjected(blocks, linked, source)) return []
      const block = linked.get(source)
      return block === undefined ? [] : [{ kind: 'message', id: `queued-${source}`, role: 'user', parts: viewParts(block, linked) }]
    })
    return [
      ...project(blocks, linked, viewMode),
      ...queued,
      ...pending.filter((bubble) => bubble.source === undefined || !isProjected(blocks, linked, bubble.source)),
    ]
  }, [blocks, head, linked, pending, viewMode])
  const openTool = useMemo(() => pendingTool(blocks), [blocks])
  const progress = sending
    ? 'Sending input'
    : openTool === undefined
      ? activity ?? (transient.length > 0
        ? 'Generating response'
        : (head?.inputQueue.length ?? 0) > 0 ? 'Input queued' : activeSource === undefined ? undefined : 'Thinking')
      : `Running ${openTool}`
  const busy = progress !== undefined

  useEffect(() => {
    const current = pending.filter((bubble) => bubble.source === undefined || !isProjected(blocks, linked, bubble.source))
    if (current.length !== pending.length) setPending(current)
  }, [blocks, linked, pending])

  useEffect(() => {
    if (activeSource !== undefined && turnComplete(blocks, activeSource)) setActiveSource(undefined)
  }, [activeSource, blocks])

  const trackScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const next = event.nativeEvent.contentOffset.y
    const distance = event.nativeEvent.contentSize.height
      - event.nativeEvent.layoutMeasurement.height
      - next
    followsTail.current = followAfterScroll(followsTail.current, scrollOffset.current, next, distance)
    scrollOffset.current = next
  }, [])

  useEffect(() => {
    if (placedInitialTail.current || head === undefined || items.length === 0) return
    placedInitialTail.current = true
    const frame = requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: false }))
    return () => cancelAnimationFrame(frame)
  }, [head, items.length])

  useEffect(() => {
    if (!followsTail.current) return
    const frame = requestAnimationFrame(() => {
      if (followsTail.current) scroll.current?.scrollToEnd({ animated: false })
    })
    return () => cancelAnimationFrame(frame)
  }, [transient])

  const followTail = useCallback(() => {
    followsTail.current = true
    requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: true }))
  }, [])

  const send = useCallback(async () => {
    const text = draft.trim()
    if (text.length === 0 || sending) return
    const local = `pending-${++pendingSequence.current}`
    setDraft('')
    setTransient('')
    setSending(true)
    setPending((current) => [...current, { kind: 'message', id: local, role: 'user', parts: [{ kind: 'text', text }], source: undefined }])
    followTail()
    try {
      const source = await api.message(rootName, [{ kind: 'text', text }])
      setActiveSource(source)
      setPending((current) => current.map((bubble) => bubble.id === local ? { ...bubble, source } : bubble))
    } catch (cause) {
      setPending((current) => current.filter((bubble) => bubble.id !== local))
      setDraft(text)
      setError(message(cause))
    } finally {
      setSending(false)
    }
  }, [api, draft, followTail, sending])

  const pickImage = useCallback(async () => {
    if (sending) return
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.9 })
    if (result.canceled) return
    const asset = result.assets[0]
    if (asset === undefined) return
    const local = `pending-${++pendingSequence.current}`
    setTransient('')
    setSending(true)
    setPending((current) => [...current, {
      kind: 'message',
      id: local,
      role: 'user',
      parts: [{ kind: 'local_image', uri: asset.uri }],
      source: undefined,
    }])
    followTail()
    try {
      const bytes = await (await fetch(asset.uri)).arrayBuffer()
      const source = await api.blob(rootName, bytes, asset.mimeType ?? 'image/jpeg')
      setActiveSource(source)
      setPending((current) => current.map((bubble) => bubble.id === local ? { ...bubble, source } : bubble))
    } catch (cause) {
      setPending((current) => current.filter((bubble) => bubble.id !== local))
      setError(message(cause))
    } finally {
      setSending(false)
    }
  }, [api, followTail, sending])

  const interrupt = useCallback(async () => {
    try {
      await api.interrupt(rootName)
      setTransient('')
      setActivity(undefined)
      setActiveSource(undefined)
    } catch (cause) {
      setError(message(cause))
    }
  }, [api])

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar style="light" />
      <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={styles.chat}>
          <View style={styles.header}>
            <View style={styles.headerTop}>
              <View style={styles.identity}>
                <Text style={styles.brand}>Berry</Text>
                <Text style={styles.head} numberOfLines={1}>
                  {rootName} · {config === undefined ? 'model…' : config.model.model}
                </Text>
              </View>
              <View style={styles.connection}>
                <View style={[styles.dot, online ? styles.dotOnline : styles.dotOffline]} />
                <Text style={styles.connectionText}>{online ? 'connected' : 'offline'}</Text>
              </View>
            </View>
            <View style={styles.viewSwitch}>
              <ModeButton label="Messages" active={viewMode === 'messages'} onPress={() => setViewMode('messages')} />
              <ModeButton label="All activity" active={viewMode === 'all'} onPress={() => setViewMode('all')} />
            </View>
          </View>

          <ScrollView
            ref={scroll}
            style={styles.feed}
            contentContainerStyle={styles.feedContent}
            keyboardShouldPersistTaps="handled"
            onScroll={trackScroll}
            onScrollBeginDrag={() => { followsTail.current = false }}
            scrollEventThrottle={16}
          >
            {items.length === 0 && !busy ? (
              <View style={styles.empty}>
                <Text style={styles.emptyTitle}>New trajectory</Text>
                <Text style={styles.emptyText}>Send a message or image to begin.</Text>
              </View>
            ) : null}
            {items.map((item) => item.kind === 'message'
              ? <BubbleView key={item.id} bubble={item} api={api} />
              : <TraceView key={item.id} item={item} />)}
            {transient.length > 0 ? (
              <View style={[styles.bubble, styles.assistantBubble]}>
                <Text style={styles.assistantText}>{transient}</Text>
                <View style={styles.caret} />
              </View>
            ) : null}
            {progress === undefined ? null : (
              <View style={styles.progress}>
                <ActivityIndicator color={colors.accent} size="small" />
                <Text style={styles.progressText}>{progress}</Text>
              </View>
            )}
          </ScrollView>

          {error === undefined ? null : (
            <Pressable style={styles.error} onPress={() => setError(undefined)}>
              <Text style={styles.errorText}>{error}</Text>
            </Pressable>
          )}

          <View style={styles.composer}>
            <Pressable style={styles.attach} onPress={() => void pickImage()} disabled={sending}>
              <Text style={styles.attachText}>＋</Text>
            </Pressable>
            <TextInput
              style={styles.input}
              value={draft}
              onChangeText={setDraft}
              onKeyPress={(event) => {
                const key = event.nativeEvent as typeof event.nativeEvent & Readonly<{
                  shiftKey?: boolean
                  isComposing?: boolean
                }>
                if (Platform.OS !== 'web' || key.key !== 'Enter' || key.shiftKey === true || key.isComposing === true) return
                event.preventDefault()
                void send()
              }}
              onSubmitEditing={() => void send()}
              placeholder="Message"
              placeholderTextColor="#7e808a"
              multiline
              submitBehavior="submit"
              returnKeyType="send"
              maxLength={20_000}
            />
            {busy ? (
              <Pressable style={styles.stop} onPress={() => void interrupt()}>
                <View style={styles.stopIcon} />
              </Pressable>
            ) : (
              <Pressable style={[styles.send, draft.trim().length === 0 && styles.disabled]} onPress={() => void send()} disabled={draft.trim().length === 0}>
                <Text style={styles.sendText}>↑</Text>
              </Pressable>
            )}
          </View>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

function BubbleView({ bubble, api }: Readonly<{ bubble: Bubble; api: BerryApi }>) {
  const user = bubble.role === 'user'
  return (
    <View style={[styles.bubble, user ? styles.userBubble : styles.assistantBubble]}>
      {bubble.parts.map((part, index) => {
        if (part.kind === 'text') return <Text key={index} style={user ? styles.userText : styles.assistantText}>{part.text}</Text>
        if (part.kind === 'json') return <Text key={index} style={user ? styles.userText : styles.assistantText}>{JSON.stringify(part.value, null, 2)}</Text>
        if (part.kind === 'image') return <Image key={index} source={api.blobSource(part.blob)} style={styles.image} resizeMode="cover" />
        if (part.kind === 'local_image') return <Image key={index} source={{ uri: part.uri }} style={styles.image} resizeMode="cover" />
        return <Text key={index} style={styles.reference}>{part.block.slice(0, 20)}…</Text>
      })}
    </View>
  )
}

function ModeButton({ label, active, onPress }: Readonly<{ label: string; active: boolean; onPress: () => void }>) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      style={[styles.modeButton, active && styles.modeButtonActive]}
      onPress={onPress}
    >
      <Text style={[styles.modeText, active && styles.modeTextActive]}>{label}</Text>
    </Pressable>
  )
}

function TraceView({ item }: Readonly<{ item: TraceItem }>) {
  return (
    <View style={styles.trace}>
      <View style={styles.traceHeader}>
        <Text style={styles.traceLabel}>{item.label}</Text>
        {item.status === undefined ? null : <Text style={styles.traceStatus}>{item.status}</Text>}
      </View>
      <Text style={styles.traceMeta}>{item.meta}</Text>
      <Text style={styles.traceJson}>{JSON.stringify(item.value, null, 2)}</Text>
    </View>
  )
}

function project(path: readonly Block[], linked: ReadonlyMap<string, Block>, mode: ViewMode): readonly FeedItem[] {
  const result: FeedItem[] = []
  const calls = new Map<string, string>()
  for (const block of path) {
    if (block.type !== 'message' || !isObject(block.payload)) {
      if (mode === 'all') result.push(traceBlock(block, block.type, block.payload))
      continue
    }
    const role = block.payload.role
    if (role === 'tool_call' && typeof block.payload.tool === 'string') calls.set(block.id, block.payload.tool)
    if (role === 'user' || role === 'assistant') {
      const parts = contentParts(block)
      if (role === 'user' && parts.length === 1 && parts[0]?.kind === 'block') {
        const source = linked.get(parts[0].block)
        if (source !== undefined) result.push({ kind: 'message', id: block.id, role, parts: viewParts(source, linked) })
        continue
      }
      result.push({ kind: 'message', id: block.id, role, parts: viewParts(block, linked) })
      continue
    }
    if (mode !== 'all') continue
    if (role === 'tool_call') {
      result.push(traceBlock(block, typeof block.payload.tool === 'string' ? block.payload.tool : 'tool_call', block.payload.input ?? null, 'call'))
      continue
    }
    if (role === 'tool_result') {
      const call = typeof block.payload.call === 'string' ? block.payload.call : ''
      const tool = calls.get(call) ?? 'tool_result'
      const status = typeof block.payload.status === 'string' ? block.payload.status : undefined
      result.push(traceBlock(block, tool, block.payload, status))
      continue
    }
    result.push(traceBlock(block, typeof role === 'string' ? role : 'message', block.payload))
  }
  return result
}

function traceBlock(block: Block, label: string, value: JsonValue, status?: string): TraceItem {
  return {
    kind: 'trace',
    id: block.id,
    label,
    meta: `${block.type} · ${shortId(block.id)} · ${block.provenance.kind}`,
    value,
    ...(status === undefined ? {} : { status }),
  }
}

function viewParts(block: Block, linked: ReadonlyMap<string, Block>): readonly ViewPart[] {
  if (block.type === 'blob' && isObject(block.payload) && typeof block.payload.blob === 'string' && typeof block.payload.mediaType === 'string') {
    return block.payload.mediaType.startsWith('image/')
      ? [{ kind: 'image', blob: block.payload.blob }]
      : [{ kind: 'text', text: `Attachment · ${block.payload.mediaType}` }]
  }
  if (block.type === 'process' && isObject(block.payload) && isPart(block.payload.part)) {
    return expandParts([block.payload.part], linked)
  }
  return expandParts(contentParts(block), linked)
}

function expandParts(parts: readonly MessagePart[], linked: ReadonlyMap<string, Block>): readonly ViewPart[] {
  return parts.flatMap((part): readonly ViewPart[] => {
    if (part.kind !== 'block') return [part]
    const target = linked.get(part.block)
    return target === undefined ? [part] : viewParts(target, linked)
  })
}

function contentParts(block: Block): readonly MessagePart[] {
  if (block.type !== 'message' || !isObject(block.payload) || !Array.isArray(block.payload.parts)) return []
  return block.payload.parts.filter(isPart)
}

function isPart(value: unknown): value is MessagePart {
  if (!isObject(value) || typeof value.kind !== 'string') return false
  return (value.kind === 'text' && typeof value.text === 'string')
    || (value.kind === 'json' && 'value' in value)
    || (value.kind === 'block' && typeof value.block === 'string')
}

function isAssistant(block: Block): boolean {
  return block.type === 'message' && isObject(block.payload) && block.payload.role === 'assistant'
}

function pendingTool(path: readonly Block[]): string | undefined {
  const open = new Map<string, string>()
  for (const block of path) {
    if (block.type !== 'message' || !isObject(block.payload)) continue
    if (block.payload.role === 'tool_call' && typeof block.payload.tool === 'string') open.set(block.id, block.payload.tool)
    if (block.payload.role === 'tool_result' && typeof block.payload.call === 'string') open.delete(block.payload.call)
  }
  return [...open.values()][0]
}

function turnComplete(path: readonly Block[], source: string): boolean {
  const start = path.findIndex((block) => block.type === 'message'
    && isObject(block.payload)
    && block.payload.role === 'user'
    && contentParts(block).some((part) => part.kind === 'block' && part.block === source))
  if (start < 0) return false
  let last: unknown
  for (const block of path.slice(start + 1)) {
    if (block.type === 'message' && isObject(block.payload)) last = block.payload.role
  }
  return last === 'assistant'
}

function shortId(id: string): string {
  const digest = id.split(':').at(-1) ?? id
  return digest.length > 12 ? `${digest.slice(0, 12)}…` : digest
}

function isProjected(path: readonly Block[], linked: ReadonlyMap<string, Block>, source: string): boolean {
  if (!linked.has(source)) return false
  return path.some((block) => {
    if (block.type !== 'message' || !isObject(block.payload) || block.payload.role !== 'user') return false
    return contentParts(block).some((part) => part.kind === 'block' && part.block === source)
  })
}

function mergeBlocks(current: readonly Block[], incoming: readonly Block[]): readonly Block[] {
  const seen = new Set(current.map((block) => block.id))
  return [...current, ...incoming.filter((block) => !seen.has(block.id))]
}

function followAfterScroll(
  following: boolean,
  previousOffset: number,
  nextOffset: number,
  distanceFromTail: number,
): boolean {
  if (distanceFromTail <= 48) return true
  if (Math.abs(nextOffset - previousOffset) > 0.5) return false
  return following
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown_fault'
}

async function pause(milliseconds: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, milliseconds))
}

const colors = { background: '#101114', panel: '#18191e', border: '#292b32', text: '#f4f2ed', muted: '#90929c', accent: '#ff7657' }

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.background },
  screen: { flex: 1 },
  chat: { flex: 1, width: '100%', maxWidth: 840, alignSelf: 'center' },
  header: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 10, gap: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  headerTop: { minHeight: 38, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  identity: { flex: 1, minWidth: 0 },
  brand: { color: colors.text, fontSize: 20, fontWeight: '700', letterSpacing: 0.2 },
  head: { color: colors.muted, fontSize: 11, marginTop: 2 },
  connection: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  dotOnline: { backgroundColor: '#69d28f' },
  dotOffline: { backgroundColor: '#e66666' },
  connectionText: { color: colors.muted, fontSize: 12 },
  viewSwitch: { alignSelf: 'flex-start', flexDirection: 'row', padding: 3, borderRadius: 10, backgroundColor: colors.panel, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  modeButton: { paddingHorizontal: 12, paddingVertical: 6, borderRadius: 7 },
  modeButtonActive: { backgroundColor: '#30323a' },
  modeText: { color: colors.muted, fontSize: 12, fontWeight: '600' },
  modeTextActive: { color: colors.text },
  feed: { flex: 1 },
  feedContent: { paddingHorizontal: 16, paddingVertical: 24, gap: 12, flexGrow: 1 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingBottom: 80 },
  emptyTitle: { color: colors.text, fontSize: 22, fontWeight: '600' },
  emptyText: { color: colors.muted, fontSize: 14, marginTop: 8 },
  bubble: { maxWidth: '88%', borderRadius: 20, paddingHorizontal: 16, paddingVertical: 12, gap: 8 },
  userBubble: { alignSelf: 'flex-end', backgroundColor: colors.accent, borderBottomRightRadius: 6 },
  assistantBubble: { alignSelf: 'flex-start', backgroundColor: colors.panel, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, borderBottomLeftRadius: 6 },
  userText: { color: '#1b1110', fontSize: 16, lineHeight: 23 },
  assistantText: { color: colors.text, fontSize: 16, lineHeight: 23 },
  reference: { color: colors.muted, fontSize: 12, fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace' }) },
  image: { width: 240, height: 220, borderRadius: 12, backgroundColor: colors.border },
  caret: { width: 6, height: 16, backgroundColor: colors.accent },
  trace: { alignSelf: 'stretch', paddingHorizontal: 13, paddingVertical: 11, gap: 6, borderRadius: 12, backgroundColor: '#14151a', borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  traceHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  traceLabel: { flex: 1, color: colors.text, fontSize: 13, fontWeight: '700' },
  traceStatus: { color: colors.accent, fontSize: 11, fontWeight: '700' },
  traceMeta: { color: colors.muted, fontSize: 10, fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace' }) },
  traceJson: { color: '#c5c7d0', fontSize: 12, lineHeight: 17, fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace' }) },
  progress: { alignSelf: 'flex-start', minHeight: 36, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 18, backgroundColor: colors.panel, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  progressText: { color: colors.muted, fontSize: 12, fontWeight: '600' },
  error: { marginHorizontal: 16, marginBottom: 8, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 10, backgroundColor: '#3a1d20' },
  errorText: { color: '#ffb8b8', fontSize: 12 },
  composer: { margin: 12, padding: 8, minHeight: 56, maxHeight: 160, borderRadius: 28, backgroundColor: colors.panel, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, flexDirection: 'row', alignItems: 'flex-end', gap: 8 },
  attach: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  attachText: { color: colors.muted, fontSize: 28, lineHeight: 31, fontWeight: '300' },
  input: { flex: 1, minHeight: 40, maxHeight: 130, paddingHorizontal: 4, paddingTop: 10, paddingBottom: 9, color: colors.text, fontSize: 16 },
  send: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' },
  sendText: { color: '#24100b', fontSize: 24, fontWeight: '700', lineHeight: 27 },
  stop: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.text, alignItems: 'center', justifyContent: 'center' },
  stopIcon: { width: 12, height: 12, borderRadius: 2, backgroundColor: colors.background },
  disabled: { opacity: 0.35 },
})
