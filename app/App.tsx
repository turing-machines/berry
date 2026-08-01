import { StatusBar } from 'expo-status-bar'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native'

import { useMachine, type Block } from './src/machine'
import { Row } from './src/rows'
import { ScreenPanel } from './src/screen-panel'
import { isSurfaceName, screensOf } from './src/screens'
import Surface, {
  inline,
  patchOf,
  patchesFor,
  updateOf,
  versionFor,
  proseOf,
  renderable,
  type Action,
} from './src/surface'
import { TapeView } from './src/tape-view'
import { C, mono, type Palette } from './src/theme'

const COLUMN = 820

export default function App() {
  const {
    blocks,
    tools,
    names,
    model,
    connected,
    busy,
    error,
    say,
    screen,
    loadOlder,
    exhausted,
    fetchBlock,
    endpoint,
  } = useMachine()
  const [draft, setDraft] = useState('')
  const [showTools, setShowTools] = useState(false)
  // The root screen's two faces (screen.md §5). Wide displays compose them:
  // transcript left, the surface the machine drew right, behind the same
  // draggable separator the sub-screens use. Narrow displays alternate:
  // the surface takes the front, the transcript stays one toggle away.
  const [front, setFront] = useState<'screen' | 'chat'>('chat')
  const [showTape, setShowTape] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const list = useRef<FlatList<Block>>(null)
  const input = useRef<TextInput>(null)
  // A screen beside the root needs the width; below it, over it.
  const winW = useWindowDimensions().width
  const wide = winW >= 1000

  // The split is remembered as a fraction of the window — half by default —
  // so the shape survives reloads and browser resizes alike.
  const [ratio, setRatio] = useState(() => {
    const v = Number((globalThis as any).localStorage?.getItem('berry.split'))
    return Number.isFinite(v) && v >= 0.2 && v <= 0.8 ? v : 0.5
  })
  const [dragging, setDragging] = useState(false)
  const sideWidth = Math.round(winW * ratio)
  const startW = useRef(0)
  const widthRef = useRef(sideWidth)
  widthRef.current = sideWidth
  const ratioRef = useRef(ratio)
  ratioRef.current = ratio

  // Width moves by the drag delta from the grab point — absolute coordinates
  // are unreliable on web — and the responder is never given up mid-drag.
  const drag = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) > 2,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          startW.current = widthRef.current
          setDragging(true)
        },
        onPanResponderMove: (_e, g) =>
          setRatio(Math.min(Math.max((startW.current - g.dx) / winW, 0.2), 0.8)),
        onPanResponderRelease: () => {
          setDragging(false)
          ;(globalThis as any).localStorage?.setItem('berry.split', String(ratioRef.current))
        },
        onPanResponderTerminate: () => setDragging(false),
      }),
    [winW],
  )

  // berry's own line and the screens of the lines it spawned (screens.ts).
  const derived = useMemo(() => screensOf(blocks), [blocks])

  // The machine steps one turn at a time, and the port says when it rests:
  // idle means nothing runs — a screen whose call or merge fell outside the
  // replayed tail settles to done instead of "running" forever.
  const screens = useMemo(() => {
    if (busy) return derived
    const all = new Map(
      [...derived.all].map(([id, w]) => [id, w.done ? w : { ...w, done: true }]),
    )
    return { ...derived, all }
  }, [derived, busy])

  const root = screens.rows.get('main') ?? []

  // A screen that no longer exists (fresh tape, reconnect) must not stay open.
  useEffect(() => {
    if (open && !screens.all.has(open)) setOpen(null)
  }, [open, screens])

  // The taskbar shows what matters now: running screens, then the freshest
  // finished ones — not the whole history (that lives in the transcripts).
  const tasks = useMemo(() => {
    const all = [...screens.all.values()]
    const running = all.filter((w) => !w.done).reverse()
    const done = all.filter((w) => w.done).reverse()
    return [...running, ...done].slice(0, 6)
  }, [screens])
  const hiddenTasks = screens.all.size - tasks.length

  // Every block a screen* name has pointed at renders on a pane, not as a
  // chat bubble — berry's surface and every line's own surface alike.
  const specHashes = useMemo(() => {
    const set = new Set<string>()
    for (const b of blocks)
      if (b.type === 'ref' && isSurfaceName(b.payload?.name)) set.add(String(b.payload.at))
    if (screen) set.add(screen.hash)
    return set
  }, [blocks, screen])

  // Screen panels resolve their surface refs against the replayed blocks.
  const byHash = useMemo(() => new Map(blocks.map((b) => [b.hash, b])), [blocks])
  const resolve = useCallback((hash: string) => byHash.get(hash), [byHash])

  // An interface is content, not ceremony: the pane shows the newest
  // self-declaring surface block on berry's line — no ref needed. A newer
  // ref("screen") pins its target instead — and a pin always materializes,
  // prose included (no silent no-ops). The newest signal wins.
  const pos = useMemo(() => {
    const m = new Map<string, number>()
    blocks.forEach((b, i) => m.set(b.hash, i))
    return m
  }, [blocks])
  const surface = useMemo((): { block: Block; pinned: boolean } | null => {
    let content: Block | null = null
    const main = screens.rows.get('main') ?? []
    for (let k = main.length - 1; k >= 0; k--) {
      const b = main[k]!
      if (b.type === 'assistant' && renderable(b)) {
        content = b
        break
      }
    }
    let pinned: Block | null = null
    let pinAt = -1
    for (let k = blocks.length - 1; k >= 0; k--) {
      const b = blocks[k]!
      if (b.type !== 'ref' || String(b.payload?.name) !== 'screen') continue
      const target = byHash.get(String(b.payload.at))
      if (target) {
        // A pin always materializes — prose included: a fumbled pin must
        // show what it hit, never silently keep the previous face.
        pinned = target
        pinAt = k
      }
      break // only the newest screen ref counts
    }
    if (content && pinned)
      return (pos.get(content.hash) ?? -1) > pinAt
        ? { block: content, pinned: false }
        : { block: pinned, pinned: true }
    if (content) return { block: content, pinned: false }
    if (pinned) return { block: pinned, pinned: true }
    return screen ? { block: screen, pinned: true } : null
  }, [blocks, byHash, screens, pos, screen])

  // A fresh interface takes the front: the machine has something to show.
  useEffect(() => {
    if (surface) setFront('screen')
  }, [surface?.block.hash])

  // A screen event names the surface it came from; an inline card adds the
  // hash of its block — content addressing is the message scoping here —
  // and any event carries the data the user changed on the surface.
  const act = useCallback(
    (a: Action, surface = 'screen', at?: string, data?: Record<string, unknown>) =>
      say(
        JSON.stringify({
          action: a,
          screen: surface,
          ...(at ? { at } : {}),
          ...(data ? { data } : {}),
        }),
      ),
    [say],
  )

  // The face's data: patches on berry's line past the face block.
  const facePatches = useMemo(
    () =>
      surface
        ? patchesFor(screens.rows.get('main') ?? [], surface.block.hash, true)
        : undefined,
    [surface, screens],
  )
  // Follow the tape only while the reader is already at the bottom; someone
  // scrolled up is reading, and must not be yanked away. `away` mirrors it
  // as state, so the jump-back button can render.
  const following = useRef(true)
  const [away, setAway] = useState(false)

  const s = useMemo(() => makeStyles(C), [])

  /**
   * Hard bottom. scrollToEnd trusts a content height that the last block has
   * not been measured into yet, which lands short; an absurd offset is clamped
   * to the true maximum by the platform, so it lands exactly.
   */
  const pin = useCallback(() => {
    const l = list.current
    if (!l) return
    l.scrollToOffset({ offset: 1e7, animated: false })
    requestAnimationFrame(() => l.scrollToOffset({ offset: 1e7, animated: false }))
  }, [])

  const send = () => {
    const text = draft.trim()
    if (!text || busy || !connected) return
    say(text)
    setDraft('')
    following.current = true // your own message always brings you back down
    setAway(false)
    pin()
    // The composer keeps the focus: you are mid-conversation, not done with it.
    requestAnimationFrame(() => input.current?.focus())
  }

  const onScroll = (e: any) => {
    const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent
    const f = contentOffset.y + layoutMeasurement.height >= contentSize.height - 48
    following.current = f
    setAway((a) => (a === !f ? a : !f))
  }

  // Opening the page drops you at the end of the tape, where the machine is
  // now. The list measures itself in stages, so pin again as it settles —
  // fire-and-forget on purpose: a cleanup here would be run on every new
  // block and cancel the very re-pins that make landing at the end reliable.
  // History paging stays quiet until the anchor has settled.
  const anchored = useRef(false)
  const anchorSettled = useRef(false)
  useEffect(() => {
    if (anchored.current || blocks.length === 0) return
    anchored.current = true
    following.current = true
    pin()
    for (const ms of [150, 400, 900]) setTimeout(pin, ms)
    setTimeout(() => (anchorSettled.current = true), 1200)
  }, [blocks.length, pin])

  // Enter sends. Ctrl/Cmd/Shift+Enter breaks the line.
  const onKeyPress = (e: any) => {
    if (e?.nativeEvent?.key !== 'Enter') return
    const { ctrlKey, metaKey, shiftKey } = e.nativeEvent
    e.preventDefault?.()
    if (ctrlKey || metaKey || shiftKey) setDraft((d) => d + '\n')
    else send()
  }

  const idle = busy || !connected || !draft.trim()
  const screenFront = !!surface && front === 'screen'
  // Where the surface lives: beside the chat (wide; an opened sub-screen
  // takes the slot), or in place of the transcript (narrow).
  const surfaceSide = screenFront && wide && !open
  const surfaceOver = screenFront && !wide

  return (
    <View style={s.root}>
      <StatusBar style="dark" />

      <View style={s.header}>
        <View style={s.center}>
          <View style={s.headerRow}>
            <Text style={s.brand}>berry</Text>
            <View style={[s.dot, { backgroundColor: connected ? C.live : C.down }]} />
            <Text style={s.meta} numberOfLines={1}>
              {connected ? model || 'connecting…' : endpoint}
            </Text>
            <Pressable onPress={() => setShowTape((v) => !v)} hitSlop={10}>
              <Text style={[s.toolCount, !showTape && { color: C.dim }]}>tape</Text>
            </Pressable>
            {surface && (
              <Pressable
                onPress={() => setFront((f) => (f === 'screen' ? 'chat' : 'screen'))}
                hitSlop={10}
              >
                <Text style={[s.toolCount, !screenFront && { color: C.dim }]}>
                  {wide || !screenFront ? 'screen' : 'chat'}
                </Text>
              </Pressable>
            )}
            <Pressable onPress={() => setShowTools((v) => !v)} hitSlop={10}>
              <Text style={s.toolCount}>{tools.length} tools</Text>
            </Pressable>
          </View>

          {tasks.length > 0 && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={s.taskbar}
              contentContainerStyle={s.taskbarRow}
            >
              {tasks.map((w) => (
                <Pressable
                  key={w.id}
                  onPress={() => setOpen(open === w.id ? null : w.id)}
                  style={[s.task, open === w.id && s.taskOpen]}
                >
                  <View style={[s.taskDot, { backgroundColor: w.done ? C.live : C.accent }]} />
                  <Text style={s.taskText} numberOfLines={1}>
                    {w.tool}
                  </Text>
                </Pressable>
              ))}
              {hiddenTasks > 0 && <Text style={s.taskMore}>{`+${hiddenTasks} earlier`}</Text>}
            </ScrollView>
          )}

          {showTools && (
            <View style={s.tools}>
              {tools.length === 0 ? (
                <Text style={s.toolEmpty}>nothing mounted yet — ask the machine to build something</Text>
              ) : (
                tools.map((t) => (
                  <Text key={t.name} style={s.tool} numberOfLines={1}>
                    <Text style={{ color: t.kind === 'code' ? C.code : C.accent }}>{t.name}</Text>
                    <Text style={s.toolDesc}>{`  ${t.description}`}</Text>
                  </Text>
                ))
              )}
            </View>
          )}
        </View>
      </View>

      {showTape && (
        <TapeView
          blocks={blocks}
          byHash={byHash}
          names={names}
          screens={screens}
          exhausted={exhausted}
          loadOlder={loadOlder}
          fetchBlock={fetchBlock}
          wide={wide}
        />
      )}

      <View style={[s.split, showTape && s.hidden]}>
      <KeyboardAvoidingView
        style={s.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 8 : 0}
      >
        {surfaceOver ? (
          <View style={s.screenFront}>
            <View style={[s.center, s.flex]}>
              <Surface block={versionFor(root, surface!.block.hash) ?? surface!.block} pinned={surface!.pinned} patches={facePatches} onAction={(a, d) => act(a, 'screen', undefined, d)} />
            </View>
          </View>
        ) : (
        <FlatList
          ref={list}
          data={root}
          keyExtractor={(b) => b.hash}
          renderItem={({ item }) => {
            const spec =
              (item.type === 'assistant' && (specHashes.has(item.hash) || renderable(item))) ||
              !!updateOf(item)
            const card = !spec && inline(item)
            const patch = !spec && !card && !!patchOf(item)
            return (
              <Row
                block={item}
                spec={spec}
                card={card}
                patch={patch}
                patches={card ? patchesFor(root, item.hash) : undefined}
                version={card ? versionFor(root, item.hash) : undefined}
                prose={spec || card || patch ? proseOf(item) : undefined}
                onAction={(a, d) => act(a, 'screen', item.hash, d)}
                screen={item.type === 'call' ? screens.all.get(item.hash) : undefined}
                onOpen={setOpen}
              />
            )
          }}
          contentContainerStyle={s.listContent}
          onScroll={onScroll}
          scrollEventThrottle={64}
          onLayout={() => following.current && pin()}
          // Unanimated: each block would otherwise queue its own scroll and the
          // list would twitch its way down while the machine works.
          onContentSizeChange={() => following.current && pin()}
          // The tape unrolls as the reader nears its start; prepended pages
          // must not move what the reader is looking at, and never before
          // the opening anchor has settled at the end.
          onStartReached={() => anchorSettled.current && loadOlder()}
          onStartReachedThreshold={0.6}
          maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
          ListHeaderComponent={
            blocks.length === 0 ? null : (
              <Text style={s.older}>{exhausted ? '— genesis —' : '· · ·'}</Text>
            )
          }
          ListEmptyComponent={
            <Text style={s.empty}>
              berry boots with five gates and one peripheral computer.{'\n'}
              Everything else it can do, you grow from here.
            </Text>
          }
        />
        )}

        {!surfaceOver && away && (
          <Pressable
            onPress={() => {
              following.current = true
              setAway(false)
              pin()
            }}
            style={({ pressed }) => [s.jump, pressed && { opacity: 0.7 }]}
          >
            <Text style={s.jumpText}>↓</Text>
          </Pressable>
        )}

        {/* Fixed height: the strip must never resize the list under the reader. */}
        <View style={[s.center, s.status]}>
          {error ? (
            <Text style={s.error} numberOfLines={1}>
              {error}
            </Text>
          ) : busy ? (
            <>
              <ActivityIndicator size="small" color={C.dim} />
              <Text style={s.busyText}>stepping…</Text>
            </>
          ) : null}
        </View>

        <View style={s.composerBar}>
          <View style={[s.center, s.composer]}>
            <TextInput
              ref={input}
              style={s.input}
              value={draft}
              onChangeText={setDraft}
              placeholder={connected ? 'say something to the machine' : 'waiting for the machine…'}
              placeholderTextColor={C.dim}
              multiline
              editable={connected}
              autoFocus
              submitBehavior="submit"
              onSubmitEditing={send}
              onKeyPress={onKeyPress}
            />
            <Pressable
              onPress={send}
              disabled={idle}
              style={({ pressed }) => [s.send, idle && s.sendOff, pressed && { opacity: 0.7 }]}
            >
              <Text style={s.sendText}>↑</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>

      {surfaceSide && (
        <>
          <View style={s.handle} {...drag.panHandlers}>
            <View style={s.handleBar} />
          </View>
          <View style={[s.side, { width: sideWidth }]}>
            <Surface block={versionFor(root, surface!.block.hash) ?? surface!.block} pinned={surface!.pinned} patches={facePatches} onAction={(a, d) => act(a, 'screen', undefined, d)} />
          </View>
        </>
      )}

      {open && wide && (
        <>
          <View style={s.handle} {...drag.panHandlers}>
            <View style={s.handleBar} />
          </View>
          <View style={[s.side, { width: sideWidth }]}>
            <ScreenPanel
              screens={screens}
              id={open}
              specHashes={specHashes}
              resolve={resolve}
              onOpen={setOpen}
              onClose={() => setOpen(null)}
              onAction={act}
              onOlder={loadOlder}
            />
          </View>
        </>
      )}
      </View>

      {open && !wide && (
        <View style={s.overlay}>
          <ScreenPanel
            screens={screens}
            id={open}
            specHashes={specHashes}
            resolve={resolve}
            onOpen={setOpen}
            onClose={() => setOpen(null)}
            onAction={act}
            onOlder={loadOlder}
          />
        </View>
      )}

      {/* While dragging, a shield keeps mouse events out of iframes and
          presses out of the panes — the responder already owns the gesture. */}
      {dragging && <View style={s.shield} />}
    </View>
  )
}

type Styles = ReturnType<typeof makeStyles>

function makeStyles(C: Palette) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    flex: { flex: 1 },

    // One reading column, centred; the bars around it span the window.
    center: { width: '100%', maxWidth: COLUMN, alignSelf: 'center' },

    header: {
      paddingTop: Platform.OS === 'ios' ? 56 : 40,
      paddingHorizontal: 16,
      paddingBottom: 10,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
    },
    headerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    brand: { color: C.text, fontSize: 17, fontWeight: '600', letterSpacing: 0.3 },
    dot: { width: 7, height: 7, borderRadius: 4 },
    meta: { color: C.dim, fontSize: 12, flex: 1, fontFamily: mono },
    toolCount: { color: C.accent, fontSize: 12, fontFamily: mono },

    // The surface as the front face: it owns the space the transcript
    // otherwise has; the flex chain reaches the renderer so it fills.
    screenFront: { flex: 1, backgroundColor: C.bg },

    tools: { marginTop: 10, gap: 4 },
    tool: { fontSize: 12, fontFamily: mono },
    toolDesc: { color: C.dim },
    toolEmpty: { color: C.dim, fontSize: 12, fontStyle: 'italic' },

    listContent: { padding: 16, gap: 8, width: '100%', maxWidth: COLUMN, alignSelf: 'center' },
    empty: { color: C.dim, fontSize: 13, textAlign: 'center', marginTop: 80, lineHeight: 21 },
    older: { color: C.dim, fontSize: 11, textAlign: 'center', paddingVertical: 6 },

    jump: {
      position: 'absolute',
      left: '50%',
      transform: [{ translateX: -19 }],
      bottom: 108,
      width: 38,
      height: 38,
      borderRadius: 19,
      backgroundColor: C.bg,
      borderWidth: 1,
      borderColor: C.border,
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 2,
    },
    jumpText: { color: C.accent, fontSize: 17, fontWeight: '600' },

    split: { flex: 1, flexDirection: 'row' },
    hidden: { display: 'none' },
    side: {},
    handle: {
      width: 12,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: C.bg,
      ...(Platform.OS === 'web' ? ({ cursor: 'col-resize' } as object) : null),
    },
    handleBar: { width: 2, borderRadius: 1, height: '100%', backgroundColor: C.border },
    shield: {
      position: 'absolute',
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      ...(Platform.OS === 'web' ? ({ cursor: 'col-resize' } as object) : null),
    },

    taskbar: { marginTop: 8, flexGrow: 0 },
    taskbarRow: { gap: 6, paddingRight: 8 },
    task: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: C.surface,
      borderWidth: 1,
      borderColor: C.border,
      borderRadius: 999,
      paddingHorizontal: 10,
      paddingVertical: 4,
      maxWidth: 180,
    },
    taskOpen: { borderColor: C.accent },
    taskDot: { width: 6, height: 6, borderRadius: 3 },
    taskText: { color: C.text, fontSize: 12, fontFamily: mono },
    taskMore: { color: C.dim, fontSize: 12, alignSelf: 'center', paddingHorizontal: 4 },
    overlay: {
      position: 'absolute',
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      backgroundColor: C.bg,
      paddingTop: Platform.OS === 'ios' ? 56 : 40,
    },

    status: {
      height: 26,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      paddingHorizontal: 18,
    },
    busyText: { color: C.dim, fontSize: 12, fontFamily: mono },
    error: { color: C.down, fontSize: 12, fontFamily: mono, flex: 1 },

    composerBar: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.border },
    composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, padding: 12 },
    input: {
      flex: 1,
      color: C.text,
      fontSize: 15,
      maxHeight: 120,
      backgroundColor: C.surface,
      borderWidth: 1,
      borderColor: C.border,
      borderRadius: 12,
      paddingHorizontal: 14,
      paddingVertical: 10,
    },
    send: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: C.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sendOff: { backgroundColor: C.border },
    sendText: { color: C.onAccent, fontSize: 18, fontWeight: '700' },
  })
}
