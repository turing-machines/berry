import { Fragment, useEffect, useRef, useState } from 'react'
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native'

import type { Block } from './machine'
import { Row } from './rows'
import Surface, {
  inline,
  patchOf,
  patchesFor,
  updateOf,
  versionFor,
  proseOf,
  renderable,
  type Action,
} from './surface'
import { C, mono } from './theme'
import { isSurfaceName, type Screens } from './screens'

/**
 * One line's screen, composited beside berry's. If the line's owner drew a
 * surface (the newest screen* ref on the line), the drawing is the face and
 * the transcript sits behind the log toggle — an OS shows an app's UI, not
 * its stdout. The title bar is a breadcrumb of the spawn path; "berry" at
 * the root closes back to the main line.
 */
export function ScreenPanel({
  screens,
  id,
  specHashes,
  resolve,
  onOpen,
  onClose,
  onAction,
  onOlder,
}: {
  screens: Screens
  id: string
  specHashes: Set<string>
  resolve: (hash: string) => Block | undefined
  onOpen: (id: string) => void
  onClose: () => void
  onAction: (a: Action, screen: string, at?: string, data?: Record<string, unknown>) => void
  onOlder: () => void
}) {
  const scr = screens.all.get(id)
  const rows = screens.rows.get(id) ?? []
  const list = useRef<FlatList<Block>>(null)
  const following = useRef(true)
  const [away, setAway] = useState(false)

  const path: { id: string; tool: string }[] = []
  for (let w = scr; w; w = screens.all.get(w.parent)) path.unshift(w)

  // The line's face: content declares itself — the newest renderable block
  // the line produced, or a newer screen* ref pinning one. Walking from the
  // end, the first signal wins; a pin always materializes, prose included.
  let surfName: string | undefined
  let surfBlock: Block | undefined
  let surfPinned = false
  for (let i = rows.length - 1; i >= 0 && !surfBlock; i--) {
    const b = rows[i]!
    if (b.type === 'assistant' && renderable(b)) {
      surfName = `screen/${scr?.tool ?? ''}`
      surfBlock = b
    } else if (b.type === 'ref' && isSurfaceName(b.payload?.name)) {
      const target = resolve(String(b.payload.at))
      if (target) {
        // A pin always materializes — see surface.tsx: no silent no-ops.
        surfName = String(b.payload.name)
        surfBlock = target
        surfPinned = true
      }
    }
  }

  const [view, setView] = useState<'draw' | 'log'>('draw')
  // A fresh drawing comes to the front on its own.
  useEffect(() => {
    if (surfBlock) setView('draw')
  }, [surfBlock?.hash])
  const drawing = view === 'draw' && surfBlock !== undefined

  return (
    <View style={s.panel}>
      <View style={s.bar}>
        <Pressable onPress={onClose} hitSlop={8}>
          <Text style={s.crumbHome}>berry</Text>
        </Pressable>
        {path.map((w) => (
          <Fragment key={w.id}>
            <Text style={s.sep}>▸</Text>
            <Pressable onPress={() => onOpen(w.id)} disabled={w.id === id} hitSlop={8}>
              <Text style={[s.crumb, w.id === id && s.here]}>{w.tool}</Text>
            </Pressable>
          </Fragment>
        ))}
        <View style={s.flex} />
        {surfBlock && (
          <Pressable onPress={() => setView(drawing ? 'log' : 'draw')} hitSlop={8}>
            <Text style={s.crumb}>{drawing ? 'log' : 'screen'}</Text>
          </Pressable>
        )}
        <View style={[s.dot, { backgroundColor: scr?.done ? C.live : C.accent }]} />
        <Text style={s.status}>{scr?.done ? 'done' : 'running…'}</Text>
        <Pressable onPress={onClose} hitSlop={10}>
          <Text style={s.close}>✕</Text>
        </Pressable>
      </View>

      {drawing ? (
        <View style={s.flex}>
          <Surface
            block={versionFor(rows, surfBlock!.hash) ?? surfBlock!}
            pinned={surfPinned}
            patches={patchesFor(rows, surfBlock!.hash, true)}
            onAction={(a, d) => onAction(a, surfName!, undefined, d)}
          />
        </View>
      ) : (
        <FlatList
          ref={list}
          data={rows}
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
                patches={card ? patchesFor(rows, item.hash) : undefined}
                version={card ? versionFor(rows, item.hash) : undefined}
                prose={spec || card || patch ? proseOf(item) : undefined}
                onAction={(a, d) => onAction(a, `screen/${scr?.tool ?? ''}`, item.hash, d)}
                screen={item.type === 'call' ? screens.all.get(item.hash) : undefined}
                onOpen={onOpen}
              />
            )
          }}
          contentContainerStyle={s.content}
          onScroll={(e) => {
            const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent
            const f = contentOffset.y + layoutMeasurement.height >= contentSize.height - 48
            following.current = f
            setAway((a) => (a === !f ? a : !f))
          }}
          scrollEventThrottle={64}
          onContentSizeChange={() =>
            following.current && list.current?.scrollToEnd({ animated: false })
          }
          onStartReached={onOlder}
          onStartReachedThreshold={0.6}
          maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
        />
      )}

      {!drawing && away && (
        <Pressable
          onPress={() => {
            following.current = true
            setAway(false)
            list.current?.scrollToEnd({ animated: false })
          }}
          style={({ pressed }) => [s.jump, pressed && { opacity: 0.7 }]}
        >
          <Text style={s.jumpText}>↓</Text>
        </Pressable>
      )}
    </View>
  )
}

const s = StyleSheet.create({
  panel: { flex: 1, backgroundColor: C.bg },
  flex: { flex: 1 },

  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: C.border,
    backgroundColor: C.surface,
  },
  crumbHome: { color: C.accent, fontSize: 12, fontFamily: mono },
  sep: { color: C.dim, fontSize: 11 },
  crumb: { color: C.accent, fontSize: 12, fontFamily: mono },
  here: { color: C.text, fontWeight: '600' },
  dot: { width: 7, height: 7, borderRadius: 4 },
  status: { color: C.dim, fontSize: 11.5, fontFamily: mono },
  close: { color: C.dim, fontSize: 14, paddingLeft: 6 },

  content: { padding: 14, gap: 8 },

  jump: {
    position: 'absolute',
    left: '50%',
    transform: [{ translateX: -17 }],
    bottom: 14,
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: C.bg,
    borderWidth: 1,
    borderColor: C.border,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 2,
  },
  jumpText: { color: C.accent, fontSize: 15, fontWeight: '600' },
})
