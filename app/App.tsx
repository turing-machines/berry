import * as DocumentPicker from 'expo-document-picker'
import { StatusBar } from 'expo-status-bar'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ActivityIndicator,
  Animated,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native'

import { Feed, type FeedHandle } from './src/feed'
import { useMachine, type Block } from './src/machine'
import Viewer from './src/viewer'
import { http } from './src/net'
import { Row } from './src/rows'
import { quoteText } from '../src/core/view.ts'
import { tapeView } from './src/machine'
import { ScreenPanel } from './src/screen-panel'
import { Split } from './src/split'
import { dataRun, isSurfaceName, screensOf } from './src/screens'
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
import { C, COLUMN, FADE, lineStatus, mono, type Palette } from './src/theme'
import { ringtone, useVoice, voiceSupported } from './src/voice'

export default function App() {
  const {
    blocks,
    tools,
    names,
    model,
    voice,
    calling,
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
  const [showSystools, setShowSystools] = useState(false)
  // The voice call: one at a time, web-capability-gated (docs/voice.md).
  // Dialing is the voice_call tool's act — the button is a surface call;
  // this display then answers its own ring. A ring dialed by the machine
  // (or another display) shows as an incoming call instead.
  const call = useVoice()
  const callable = connected && !!voice && voiceSupported()
  const attached = !!call.view && call.view.status !== 'closed'
  const ringing = !attached && !!calling?.ringing
  // Pressed here → answer own ring silently; rung from elsewhere (the
  // machine itself, another display) → a real incoming call: ringtone and
  // the full-screen ring card.
  const [wantAttach, setWantAttach] = useState(false)
  const dialTool = useCallback(() => {
    setWantAttach(true)
    const language =
      typeof navigator !== 'undefined' && navigator.language ? navigator.language : undefined
    say(JSON.stringify({ action: { call: 'voice_call', ...(language ? { args: { language } } : {}) } }))
  }, [say])
  useEffect(() => {
    if (wantAttach && calling?.ringing && !call.view) {
      setWantAttach(false)
      call.answer()
    }
  }, [wantAttach, calling, call])
  const declineCall = useCallback(() => {
    void fetch(`${http()}/voice/decline`, { method: 'POST' }).catch(() => {})
  }, [])
  const incoming = ringing && !wantAttach
  useEffect(() => {
    if (!incoming) return
    return ringtone()
  }, [incoming])
  const pulse = useRef(new Animated.Value(1)).current
  useEffect(() => {
    if (!incoming) return
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1.12, duration: 650, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 1, duration: 650, useNativeDriver: true }),
      ]),
    )
    loop.start()
    return () => loop.stop()
  }, [incoming, pulse])
  // The root screen's two faces (screen.md §5). Wide displays compose them:
  // transcript left, the surface the machine drew right, behind the same
  // draggable separator the sub-screens use. Narrow displays alternate:
  // the surface takes the front, the transcript stays one toggle away.
  const [front, setFront] = useState<'screen' | 'chat'>('chat')
  const [showTape, setShowTape] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  const feed = useRef<FeedHandle>(null)
  const input = useRef<TextInput>(null)
  // A screen beside the root needs the width; below it, over it. The
  // split gesture itself lives in Split — state there, never here: a
  // dragged pixel must not re-render the whole app.
  const winW = useWindowDimensions().width
  const wide = winW >= 1000

  // berry's own line and the screens of the lines it spawned (screens.ts).
  const derived = useMemo(() => screensOf(blocks), [blocks])

  // The machine steps one turn at a time, and the port says when it rests:
  // idle means nothing runs — a screen whose ending signal (the merge, the
  // closing ref) fell outside the replayed tail settles to done instead of
  // "running" forever. The port's quiescence is truth, not a guess.
  const screens = useMemo(() => {
    if (busy) return derived
    const all = new Map(
      [...derived.all].map(([id, w]) => [id, w.done ? w : { ...w, done: true }]),
    )
    return { ...derived, all }
  }, [derived, busy])

  // The seed never draws rows: core-authored blocks are the machine's
  // own seed — systool level, not conversation. The "— genesis —" marker
  // at the top of history is their only trace; a row that renders nothing
  // would still cost the list a gap, so they never enter the feed at all.
  // One exception is load-bearing: the machine's own FAULT TRACE (a turn
  // that died) is an outcome the reader must see — hiding it is how "the
  // agent just went silent" bugs are born.
  const root = useMemo(
    () =>
      (screens.rows.get('berry') ?? []).filter(
        (b) =>
          b.by !== 'core' ||
          (b.type === 'user' && typeof b.payload === 'string' && b.payload.startsWith('fault:')),
      ),
    [screens],
  )

  // The call strip's caption is a projection of the tape — the call line's
  // newest words. Nothing rides the voice wire but sound and time
  // (docs/voice.md); the words arrive here as blocks, like everything else.
  const callCaption = useMemo(() => {
    if (!call.view) return null
    const liveCall = [...derived.all.values()].reverse().find((s) => s.tool === 'voice')
    if (!liveCall) return null
    const rows = derived.rows.get(liveCall.id) ?? []
    for (let i = rows.length - 1; i >= 0; i--) {
      const b = rows[i]!
      if (b.type === 'assistant' && b.by === 'voice') return String(b.payload)
      if (b.type === 'user' && b.by === 'user') return String(b.payload)
    }
    return null
  }, [call.view, derived])

  // A screen that no longer exists (fresh tape, reconnect) must not stay open.
  useEffect(() => {
    if (open && !screens.all.has(open)) setOpen(null)
  }, [open, screens])

  // The taskbar shows the TOP of the spawn tree, not the whole forest:
  // only lines berry spawned directly — running first, then the freshest
  // finished. A line's own spawns (ticker's alarms, a worker's workers)
  // live INSIDE it: its chip carries a live-descendants badge, its feed
  // holds their rows (each opens on tap), the breadcrumb walks back up.
  // Depth never floods the level above — that is what hierarchy is for.
  const topLevel = useMemo(
    () => [...screens.all.values()].filter((w) => w.parent === 'berry'),
    [screens],
  )
  const tasks = useMemo(() => {
    const running = topLevel.filter((w) => !w.done).reverse()
    const done = topLevel.filter((w) => w.done).reverse()
    return [...running, ...done].slice(0, 6)
  }, [topLevel])
  const hiddenTasks = topLevel.length - tasks.length
  // Live descendants per top-level screen — the badge that says "work is
  // running deeper", without spilling it onto this level.
  const liveKids = useMemo(() => {
    const m = new Map<string, number>()
    for (const w of screens.all.values()) {
      if (w.done || w.parent === 'berry') continue
      let cur = w
      for (;;) {
        const p = screens.all.get(cur.parent)
        if (!p) break
        cur = p
        if (cur.parent === 'berry') {
          m.set(cur.id, (m.get(cur.id) ?? 0) + 1)
          break
        }
      }
    }
    return m
  }, [screens])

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
    const main = screens.rows.get('berry') ?? []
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
        ? patchesFor(screens.rows.get('berry') ?? [], surface.block.hash, true)
        : undefined,
    [surface, screens],
  )

  const s = useMemo(() => makeStyles(C), [])

  /**
   * Hard bottom. scrollToEnd trusts a content height that the last block has
   * not been measured into yet, which lands short; an absurd offset is clamped
   * to the true maximum by the platform, so it lands exactly.
   */

  // Attachments wait in the tray as tiles until send; each becomes a data
  // block on the tape (POST /put), then the words follow — or an empty say
  // wakes the machine when the attachments are the whole message.
  const [tray, setTray] = useState<
    Array<{ id: string; name: string; media: string; uri: string; size: number }>
  >([])
  const [sending, setSending] = useState(false)
  const [trayError, setTrayError] = useState<string | null>(null)
  // The data viewer: any tapped tile opens here — one global overlay.
  const [viewing, setViewing] = useState<Block | null>(null)

  const pick = async () => {
    let res
    try {
      res = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true })
    } catch (e: any) {
      setTrayError(`file picker failed: ${String(e?.message ?? e)}`)
      return
    }
    if (res.canceled) return
    setTrayError(null)
    setTray((t) => [
      ...t,
      ...res.assets.map((a) => ({
        id: `${a.uri}:${a.name}`,
        name: a.name,
        media: a.mimeType ?? 'application/octet-stream',
        uri: a.uri,
        size: a.size ?? 0,
      })),
    ])
    requestAnimationFrame(() => input.current?.focus())
  }

  // Sending never waits for a turn: acts land at the act (the port has no
  // busy door), and the RUNNING turn refolds its view every step, so words
  // thrown mid-turn reach the model as new input — or, landing after its
  // last look, earn the follow-up turn by the reactive law. The busy strip
  // only informs; it must never gate the composer.
  const send = async () => {
    const text = draft.trim()
    if ((!text && !tray.length) || !connected || sending) return
    if (tray.length) {
      setSending(true)
      setTrayError(null)
      try {
        for (const a of tray) {
          const bytes = await (await fetch(a.uri)).blob()
          const r = await fetch(
            `${http()}/put?media=${encodeURIComponent(a.media)}&name=${encodeURIComponent(a.name)}`,
            { method: 'POST', body: bytes },
          )
          if (!r.ok)
            throw new Error(`${a.name}: ${(await r.json().catch(() => null))?.error ?? r.status}`)
        }
      } catch (e: any) {
        // The tray stays: nothing was silently dropped, the words not sent.
        setTrayError(String(e?.message ?? e))
        setSending(false)
        return
      }
      setSending(false)
      setTray([])
    }
    say(text)
    setDraft('')
    feed.current?.jump() // your own message always brings you back down
    // The composer keeps the focus: you are mid-conversation, not done with it.
    requestAnimationFrame(() => input.current?.focus())
  }


  // Enter sends. Ctrl/Cmd/Shift+Enter breaks the line.
  const onKeyPress = (e: any) => {
    if (e?.nativeEvent?.key !== 'Enter') return
    const { ctrlKey, metaKey, shiftKey } = e.nativeEvent
    e.preventDefault?.()
    if (ctrlKey || metaKey || shiftKey) setDraft((d) => d + '\n')
    else send()
  }

  const idle = !connected || sending || (!draft.trim() && !tray.length)
  const screenFront = !!surface && front === 'screen'
  // Where the surface lives: beside the chat (wide; an opened sub-screen
  // takes the slot), or in place of the transcript (narrow).
  const surfaceSide = screenFront && wide && !open
  const surfaceOver = screenFront && !wide

  return (
    <View style={s.root}>
      {viewing && <Viewer block={viewing} onClose={() => setViewing(null)} />}
      {incoming && (
        <View style={s.ringOverlay}>
          <View style={s.ringCard}>
            <Animated.View style={[s.ringAvatar, { transform: [{ scale: pulse }] }]}>
              <Text style={s.ringAvatarText}>✆</Text>
            </Animated.View>
            <Text style={s.ringTitle}>berry is calling</Text>
            <Text style={s.ringSub} numberOfLines={1}>
              {voice ?? 'voice'}
            </Text>
            <View style={s.ringRow}>
              <View style={s.ringAction}>
                <Pressable
                  onPress={declineCall}
                  style={({ pressed }) => [s.ringBtn, s.ringDecline, pressed && { opacity: 0.7 }]}
                >
                  <Text style={s.ringBtnText}>✕</Text>
                </Pressable>
                <Text style={s.ringLabel}>decline</Text>
              </View>
              <View style={s.ringAction}>
                <Pressable
                  onPress={() => call.answer()}
                  style={({ pressed }) => [s.ringBtn, s.ringAnswer, pressed && { opacity: 0.7 }]}
                >
                  <Text style={s.ringBtnText}>✆</Text>
                </Pressable>
                <Text style={s.ringLabel}>answer</Text>
              </View>
            </View>
          </View>
        </View>
      )}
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
              <Text style={s.toolCount}>
                {tools.filter((t) => t.kind !== 'systool').length} tools
              </Text>
            </Pressable>
          </View>

          {tasks.length > 0 && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={s.taskbar}
              contentContainerStyle={s.taskbarRow}
            >
              {tasks.map((w) => {
                const st = lineStatus(w.done)
                const kids = liveKids.get(w.id) ?? 0
                return (
                  <Pressable
                    key={w.id}
                    onPress={() => setOpen(open === w.id ? null : w.id)}
                    style={[s.task, w.done && s.taskDone, open === w.id && s.taskOpen]}
                  >
                    {st.dot && <View style={[s.taskDot, { backgroundColor: st.dot }]} />}
                    <Text style={s.taskText} numberOfLines={1}>
                      {w.name ?? w.tool}
                    </Text>
                    {kids > 0 && <Text style={s.taskKids}>{`·${kids}`}</Text>}
                  </Pressable>
                )
              })}
              {hiddenTasks > 0 && <Text style={s.taskMore}>{`+${hiddenTasks} earlier`}</Text>}
            </ScrollView>
          )}

          {showTools && (
            <View style={s.tools}>
              {/* Userland first — what the machine holds, installed or built
                  alike. The systools are its grammar: one dim row of names,
                  descriptions on tap — and a missing gesture is visible by
                  its absence from the row (closed hands must show). */}
              {tools.filter((t) => t.kind !== 'systool').length === 0 ? (
                <Text style={s.toolEmpty}>the table is empty — ask the machine to build something</Text>
              ) : (
                tools
                  .filter((t) => t.kind !== 'systool')
                  .map((t) => (
                    <Text key={t.name} style={s.tool} numberOfLines={1}>
                      <Text style={{ color: t.kind === 'code' ? C.code : C.accent }}>
                        {t.name}
                      </Text>
                      <Text style={s.toolDesc}>{`  ${t.description}`}</Text>
                    </Text>
                  ))
              )}
              {tools.some((t) => t.kind === 'systool') && (
                <Pressable onPress={() => setShowSystools((v) => !v)} hitSlop={6}>
                  <Text style={s.tool} numberOfLines={1}>
                    <Text style={s.toolDesc}>
                      {`${tools.filter((t) => t.kind === 'systool').length} systools · `}
                      {tools
                        .filter((t) => t.kind === 'systool')
                        .map((t) => t.name)
                        .join(' · ')}
                    </Text>
                  </Text>
                </Pressable>
              )}
              {showSystools &&
                tools
                  .filter((t) => t.kind === 'systool')
                  .map((t) => (
                    <Text key={t.name} style={s.tool} numberOfLines={2}>
                      <Text style={{ color: C.dim }}>{t.name}</Text>
                      <Text style={s.toolDesc}>{`  ${t.description}`}</Text>
                    </Text>
                  ))}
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

      <Split
        storageKey="berry.split"
        style={showTape ? s.hidden : undefined}
        side={
          surfaceSide ? (
            <Surface block={versionFor(root, surface!.block.hash) ?? surface!.block} pinned={surface!.pinned} patches={facePatches} onAction={(a, d) => act(a, 'screen', undefined, d)} />
          ) : open && wide ? (
            <ScreenPanel
              screens={screens}
              id={open}
              specHashes={specHashes}
              resolve={resolve}
              onOpen={setOpen}
              onClose={() => setOpen(null)}
              onAction={act}
              onView={setViewing}
              onOlder={loadOlder}
            />
          ) : null
        }
      >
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
        <Feed
          ref={feed}
          data={root}
          keyExtractor={(b: Block) => b.hash}
          renderItem={({ item, index }) => {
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
                run={dataRun(root, index)}
                prose={spec || card || patch ? proseOf(item) : undefined}
                quoted={quoteText(tapeView, item)}
                onAction={(a, d) => act(a, 'screen', item.hash, d)}
                screen={item.type === 'call' ? screens.all.get(item.hash) : undefined}
                onOpen={setOpen}
                onView={setViewing}
              />
            )
          }}
          onOlder={loadOlder}
          contentContainerStyle={s.listContent}
          header={
            blocks.length === 0 ? null : (
              <Text style={s.older}>{exhausted ? '— genesis —' : '· · ·'}</Text>
            )
          }
          empty={
            <Text style={s.empty}>
              berry boots with six systools and one peripheral computer.{'\n'}
              Everything else it can do, you grow from here.
            </Text>
          }
        />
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
              {/* The operator's hand on the glass: cut the running step.
                  The cancel lands as a trace block in the feed — the strip
                  never hides what it stopped. */}
              <Pressable
                onPress={() => fetch(`${http()}/interrupt`, { method: 'POST' }).catch(() => {})}
                hitSlop={8}
                style={({ pressed }) => [s.stop, pressed && { opacity: 0.6 }]}
              >
                <Text style={s.stopText}>■ stop</Text>
              </Pressable>
            </>
          ) : null}
        </View>

        {call.view && (
          <View style={[s.center, s.voiceStrip]}>
            <View
              style={[
                s.dot,
                {
                  backgroundColor:
                    call.view.status === 'live'
                      ? call.view.speaking
                        ? C.accent
                        : C.live
                      : call.view.status === 'connecting'
                        ? C.dim
                        : C.down,
                },
              ]}
            />
            <Text style={s.voiceText} numberOfLines={1}>
              {call.view.status === 'closed'
                ? `call ended — ${call.view.fault ?? call.view.cause ?? 'closed'}`
                : (callCaption ??
                  (call.view.status === 'live' ? 'on the line — speak' : 'calling…'))}
            </Text>
            {call.view.status !== 'closed' && (
              <>
                <Pressable onPress={() => call.mute()} hitSlop={8}>
                  <Text style={[s.voiceBtn, call.view.muted && { color: C.down }]}>
                    {call.view.muted ? 'muted' : 'mute'}
                  </Text>
                </Pressable>
                <Pressable onPress={() => call.hang()} hitSlop={8}>
                  <Text style={[s.voiceBtn, { color: C.down }]}>hang up</Text>
                </Pressable>
              </>
            )}
          </View>
        )}

        <View style={s.composerBar}>
          {tray.length > 0 && (
            <View style={[s.center, s.tray]}>
              {tray.map((a) => (
                <View key={a.id} style={s.trayTile}>
                  {a.media.startsWith('image/') ? (
                    <Image source={{ uri: a.uri }} style={s.trayImg} resizeMode="cover" />
                  ) : (
                    <View style={[s.trayImg, s.trayDoc]}>
                      <Text style={s.trayExt}>
                        {(a.name.split('.').pop() ?? 'file').toUpperCase().slice(0, 4)}
                      </Text>
                    </View>
                  )}
                  <Text style={s.trayName} numberOfLines={1}>
                    {a.name}
                  </Text>
                  <Pressable
                    onPress={() => setTray((t) => t.filter((x) => x.id !== a.id))}
                    hitSlop={6}
                    style={s.trayX}
                  >
                    <Text style={s.trayXText}>✕</Text>
                  </Pressable>
                </View>
              ))}
            </View>
          )}
          {trayError && (
            <View style={[s.center]}>
              <Text style={s.trayError}>{trayError}</Text>
            </View>
          )}
          <View style={[s.center, s.composer]}>
            {/* One field, everything inside — attach and the phone lead,
                the words in the middle, send trails: the input's own row. */}
            <View style={s.inputBox}>
              <Pressable
                onPress={pick}
                disabled={!connected || sending}
                style={({ pressed }) => [s.inputBtn, pressed && { opacity: 0.6 }]}
              >
                <Text style={s.attachText}>+</Text>
              </Pressable>
              {callable && (
                <Pressable
                  onPress={attached ? call.hang : ringing ? call.answer : dialTool}
                  style={({ pressed }) => [
                    s.inputBtn,
                    ringing && s.phoneRing,
                    attached && s.phoneLive,
                    pressed && { opacity: 0.6 },
                  ]}
                >
                  <Text style={[s.phoneText, (attached || ringing) && s.phoneTextOn]}>✆</Text>
                </Pressable>
              )}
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
                <Text style={[s.sendText, idle && s.sendTextOff]}>➤</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
      </Split>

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
            onView={setViewing}
            onOlder={loadOlder}
          />
        </View>
      )}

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

    hidden: { display: 'none' },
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
    taskDone: { opacity: FADE },
    taskDot: { width: 6, height: 6, borderRadius: 3 },
    taskText: { color: C.text, fontSize: 12, fontFamily: mono },
    taskKids: { color: C.dim, fontSize: 11, fontFamily: mono },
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
    stop: {
      marginLeft: 10,
      borderWidth: 1,
      borderColor: C.dim,
      borderRadius: 6,
      paddingHorizontal: 8,
      paddingVertical: 1,
    },
    stopText: { color: C.dim, fontSize: 12, fontFamily: mono },
    error: { color: C.down, fontSize: 12, fontFamily: mono, flex: 1 },
    voiceStrip: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
    voiceText: { color: C.dim, fontSize: 12, fontFamily: mono, flex: 1 },
    voiceBtn: { color: C.accent, fontSize: 12, fontFamily: mono },
    // The incoming call: a real ring — full-screen dim, a pulsing card, the
    // green/red pair every caller knows. The ringtone plays beside it.
    ringOverlay: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: 'rgba(18,22,28,0.45)',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 60,
    },
    ringCard: {
      width: 300,
      borderRadius: 28,
      backgroundColor: C.bg,
      borderWidth: 1,
      borderColor: C.border,
      paddingVertical: 30,
      paddingHorizontal: 24,
      alignItems: 'center',
      gap: 4,
    },
    ringAvatar: {
      width: 76,
      height: 76,
      borderRadius: 38,
      backgroundColor: C.accent,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 12,
    },
    ringAvatarText: { color: '#ffffff', fontSize: 32 },
    ringTitle: { color: C.text, fontSize: 18, fontWeight: '600' },
    ringSub: { color: C.dim, fontSize: 12, fontFamily: mono },
    ringRow: { flexDirection: 'row', gap: 48, marginTop: 22 },
    ringAction: { alignItems: 'center', gap: 8 },
    ringBtn: {
      width: 58,
      height: 58,
      borderRadius: 29,
      alignItems: 'center',
      justifyContent: 'center',
    },
    ringAnswer: { backgroundColor: C.live },
    ringDecline: { backgroundColor: C.down },
    ringBtnText: { color: '#ffffff', fontSize: 24 },
    ringLabel: { color: C.dim, fontSize: 12 },

    composerBar: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.border },
    tray: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, paddingTop: 12 },
    trayTile: { width: 72 },
    trayImg: {
      width: 72,
      height: 72,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: C.border,
      backgroundColor: C.surface,
    },
    trayDoc: { alignItems: 'center', justifyContent: 'center' },
    trayExt: { color: C.accent, fontSize: 11, fontWeight: '700', fontFamily: mono },
    trayName: { color: C.dim, fontSize: 10.5, marginTop: 3, textAlign: 'center' },
    trayX: {
      position: 'absolute',
      top: -6,
      right: -6,
      width: 20,
      height: 20,
      borderRadius: 10,
      backgroundColor: 'rgba(20,24,31,0.75)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    trayXText: { color: '#ffffff', fontSize: 10, fontWeight: '700' },
    trayError: { color: C.down, fontSize: 12, paddingTop: 8 },
    composer: { flexDirection: 'row', padding: 12 },
    // The field is the surface; every control sits inside it, bottom-aligned
    // so multiline growth keeps the buttons anchored — the messaging-app
    // grammar: quiet glyphs at rest, one filled circle to send.
    inputBox: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'flex-end',
      gap: 8,
      backgroundColor: 'transparent',
      borderWidth: 1,
      borderColor: C.border,
      borderRadius: 26,
      paddingHorizontal: 8,
      paddingVertical: 8,
    },
    // Real buttons: raised off the field with their own contour, big enough
    // to hit — round, white, outlined; the send is the one filled circle.
    inputBtn: {
      width: 40,
      height: 40,
      borderRadius: 20,
      borderWidth: 1.5,
      borderColor: C.border,
      backgroundColor: C.bg,
      alignItems: 'center',
      justifyContent: 'center',
    },
    attachText: { color: C.accent, fontSize: 26, lineHeight: 28, fontWeight: '400' },
    // The phone's color is its state — outlined at rest, green while it
    // rings, red on the line — the one-glance grammar of every phone UI.
    phoneRing: { backgroundColor: C.live, borderColor: C.live },
    phoneLive: { backgroundColor: C.down, borderColor: C.down },
    phoneText: { color: C.accent, fontSize: 21, lineHeight: 24 },
    phoneTextOn: { color: '#ffffff' },
    input: {
      flex: 1,
      color: C.text,
      fontSize: 16,
      maxHeight: 120,
      paddingHorizontal: 8,
      paddingVertical: 9,
    },
    send: {
      width: 40,
      height: 40,
      borderRadius: 20,
      borderWidth: 1.5,
      borderColor: C.accent,
      backgroundColor: C.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sendOff: { backgroundColor: C.bg, borderColor: C.border },
    sendText: {
      color: C.onAccent,
      fontSize: 18,
      marginLeft: -2,
      marginTop: 2,
      transform: [{ rotate: '-45deg' }],
    },
    sendTextOff: { color: C.dim },
  })
}
