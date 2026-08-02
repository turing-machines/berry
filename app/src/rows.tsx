import { memo } from 'react'
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native'

import type { Block } from './machine'
import { http } from './net'
import { aliveCell } from './tape-glyphs'
import { Md } from './markdown'
import type { Screen } from './screens'
import { SurfaceCard, type Action } from './surface'
import Thumb from './thumb'
import { C, mono } from './theme'

/**
 * One block of a feed, rendered. Shared by berry's own screen (the
 * main line) and every line's screen — a feed is the default
 * projection of any line.
 */
/**
 * The quote rule, the display's half: a user block whose payload is an
 * envelope `{head}`, and a merged result without output, SPEAK the second
 * parent — the tape stores the words once, every projection materializes
 * them. Callers resolve against their replayed blocks and pass the text
 * down, so a row re-renders when the quoted block arrives.
 */
export function quoteOf(b: Block, resolve: (hash: string) => Block | undefined): string | undefined {
  const wants =
    (b.type === 'user' && b.payload && typeof b.payload === 'object' && 'head' in b.payload) ||
    (b.type === 'result' && b.payload?.output === undefined)
  const at = b.parents?.[1]
  if (!wants || !at) return undefined
  const src = resolve(at)
  if (!src) return undefined
  if (src.type === 'result') return String(src.payload?.output ?? '')
  if (src.type === 'data')
    return `${src.payload?.name ?? 'data'} · ${Math.max(1, Math.round(Number(src.payload?.size ?? 0) / 1024))} KB`
  return typeof src.payload === 'string' ? src.payload : undefined
}

function RowBody({
  block,
  spec,
  card,
  patch,
  patches,
  version,
  run,
  prose,
  screen,
  quoted,
  onOpen,
  onAction,
  onView,
}: {
  block: Block
  /** This block is a surface spec: it renders on a screen's face, not here. */
  spec: boolean
  /** This block is an inline card: the spec renders here, at its place. */
  card?: boolean
  /** This block is a data patch: it feeds a surface, it is not prose. */
  patch?: boolean
  /** Data patches addressed to this card, in tape order. */
  patches?: Record<string, unknown>[]
  /** The card's newest in-place update — rendered instead of the original. */
  version?: Block
  /** A run of consecutive data blocks starting here: rendered as tiles. */
  run?: Block[]
  /** The screen this call spawned, if it spawned one. */
  screen?: Screen
  /** The words a quoting block speaks — its merged tip's text, resolved by the caller. */
  quoted?: string
  onOpen: (id: string) => void
  /** The caption that rode with a spec or patch — the model's words stay a bubble. */
  prose?: string
  /** Where a card's intent goes; the caller stamps the provenance. */
  onAction?: (a: Action, data?: Record<string, unknown>) => void
  /** Opens the data viewer on a tapped tile. */
  onView?: (b: Block) => void
}) {
  if (run?.length) return <Tiles run={run} mine={block.by === 'user'} onView={onView} />
  if (block.type === 'data') return null

  const caption = prose ? (
    <View style={[s.bubble, s.assistant]}>
      <Md>{prose}</Md>
    </View>
  ) : null

  if (spec)
    return (
      <View style={s.stack}>
        {caption}
        <Text style={[s.trace, { color: C.accent }]}>{'⊕ screen updated'}</Text>
      </View>
    )

  if (patch)
    return (
      <View style={s.stack}>
        {caption}
        <Text style={[s.trace, { color: C.accent }]}>{'⊕ data updated'}</Text>
      </View>
    )

  if (card && onAction)
    return (
      <View style={s.stack}>
        {caption}
        <SurfaceCard block={version ?? block} patches={patches} onAction={onAction} />
      </View>
    )

  if (screen && block.type === 'call') return <ScreenChip screen={screen} onOpen={onOpen} />

  if (block.type === 'user') {
    const head = block.payload && typeof block.payload === 'object' ? block.payload.head : undefined
    if (typeof head === 'string')
      return (
        <View style={[s.bubble, s.assistant]}>
          <Text style={s.byline}>{head}</Text>
          <Md>{(quoted ?? '…').trim()}</Md>
        </View>
      )
    return (
      <View style={[s.bubble, s.user]}>
        <Text style={s.text}>{String(block.payload).trim()}</Text>
      </View>
    )
  }

  if (block.type === 'assistant') {
    // The seed is systool level: core texts never draw.
    if (block.by === 'core') return null
    return (
      <View style={[s.bubble, s.assistant]}>
        {/* berry speaks unsigned. */}
        {block.by !== 'berry' && <Text style={s.byline}>{block.by}</Text>}
        <Md>{String(block.payload).trim()}</Md>
      </View>
    )
  }

  if (block.type === 'call')
    return (
      <Text style={s.trace} numberOfLines={2}>
        {'→ '}
        <Text style={{ color: C.code }}>{block.payload.name}</Text>
        {`(${short(block.payload.args, 90)})`}
      </Text>
    )

  if (block.type === 'result')
    return (
      <Text style={s.trace} numberOfLines={3}>
        {'← '}
        {short(block.payload.output ?? quoted ?? '…', 200)}
      </Text>
    )

  if (block.type === 'set') {
    // The seed is systool level: core cells never draw.
    if (block.by === 'core') return null
    // Cleared-ness mirrors the core's one liveness rule (aliveCell): a
    // grant or bare link ({key, at}) is a LIVE cell — its address shows.
    const { key, value, at } = block.payload
    const live = aliveCell(block)
    return (
      <Text style={[s.trace, { color: C.accent }]}>
        {live ? '⊕ ' : '⊖ cleared '}
        {key}
        {live && value == null && typeof at === 'string' && at !== '' ? ` → ${at}` : ''}
      </Text>
    )
  }

  if (block.type === 'ref') {
    if (block.by === 'core') return null
    return (
      <Text style={[s.trace, { color: C.accent }]}>
        {`⊗ ${block.payload.name} → ${block.payload.at}`}
      </Text>
    )
  }

  return null
}

/**
 * The stone-house contract: a row re-renders only when what it SHOWS
 * changes. Blocks are immutable (content-addressed), so hash equality
 * covers the block itself; the derived props compare by value; handler
 * identities are ignored — they change every render and mean the same.
 */
type RowProps = Parameters<typeof RowBody>[0]
export const Row = memo(RowBody, (a: RowProps, b: RowProps) =>
  a.block.hash === b.block.hash &&
  a.spec === b.spec &&
  a.card === b.card &&
  a.patch === b.patch &&
  a.prose === b.prose &&
  a.version?.hash === b.version?.hash &&
  (a.run?.map((x) => x.hash).join() ?? '') === (b.run?.map((x) => x.hash).join() ?? '') &&
  JSON.stringify(a.patches ?? null) === JSON.stringify(b.patches ?? null) &&
  a.screen?.done === b.screen?.done &&
  a.screen?.tool === b.screen?.tool &&
  a.quoted === b.quoted,
)

/**
 * Attachments as tiles: a run of consecutive data blocks by one author is
 * one container — image blocks show themselves, the rest show kind and
 * size. Tap opens the bytes. The user's run sits right, like their words.
 */
function Tiles({
  run,
  mine,
  onView,
}: {
  run: Block[]
  mine: boolean
  onView?: (b: Block) => void
}) {
  return (
    <View style={[s.tiles, mine && s.tilesMine]}>
      {run.map((b) => {
        const media = String(b.payload?.media ?? '')
        const name = String(b.payload?.name ?? '')
        const kb = Math.max(1, Math.round(Number(b.payload?.size ?? 0) / 1024))
        const url = `${http()}/blob/${b.hash}`
        // One visual attachment stands alone at its natural aspect; a set
        // packs into square tiles.
        const hero =
          run.length === 1 && (media.startsWith('image/') || media.startsWith('video/'))
        return (
          <Pressable
            key={b.hash}
            onPress={() => (onView ? onView(b) : Linking.openURL(url))}
            style={({ pressed }) => [!hero && s.tile, pressed && { opacity: 0.8 }]}
          >
            {media.startsWith('image/') || media.startsWith('video/') ? (
              <Thumb url={url} media={media} hero={hero} />
            ) : (
              <View style={[s.tileImg, s.tileDoc]}>
                {media.startsWith('audio/') && <Text style={s.tilePlay}>♪</Text>}
                <Text style={s.tileExt}>
                  {(name.split('.').pop() || media.split('/')[1] || 'bin').toUpperCase().slice(0, 4)}
                </Text>
                <Text style={s.tileKb}>{kb} KB</Text>
              </View>
            )}
            {!!name && (
              <Text style={[s.tileName, hero && s.tileNameHero]} numberOfLines={1}>
                {name}
              </Text>
            )}
          </Pressable>
        )
      })}
    </View>
  )
}

/**
 * A screen's handle, sitting in the caller's feed where the call
 * happened — the way a taskbar entry stands for a running app.
 */
function ScreenChip({ screen, onOpen }: { screen: Screen; onOpen: (id: string) => void }) {
  return (
    <Pressable
      onPress={() => onOpen(screen.id)}
      style={({ pressed }) => [s.chip, pressed && { opacity: 0.7 }]}
    >
      <View style={[s.chipDot, { backgroundColor: screen.done ? C.live : C.accent }]} />
      <Text style={s.chipName}>{screen.tool}</Text>
      <Text style={s.chipStatus}>{screen.done ? 'done' : 'running…'}</Text>
      <Text style={s.chipOpen}>⧉</Text>
    </Pressable>
  )
}

const short = (v: unknown, n = 120) =>
  String(typeof v === 'string' ? v : JSON.stringify(v))
    .replace(/\s+/g, ' ')
    .slice(0, n)

const s = StyleSheet.create({
  bubble: { padding: 12, borderRadius: 14, maxWidth: '92%' },
  user: {
    alignSelf: 'flex-end',
    backgroundColor: C.userBg,
    borderWidth: 1,
    borderColor: C.userBorder,
  },
  assistant: {
    alignSelf: 'flex-start',
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
  },
  text: { color: C.text, fontSize: 15, lineHeight: 22 },
  byline: { color: C.accent, fontSize: 11, fontFamily: mono, marginBottom: 4 },

  trace: { color: C.dim, fontSize: 11.5, fontFamily: mono, lineHeight: 17, paddingHorizontal: 2 },

  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'flex-start',
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  chipDot: { width: 7, height: 7, borderRadius: 4 },
  chipName: { color: C.text, fontSize: 13, fontWeight: '600', fontFamily: mono },
  chipStatus: { color: C.dim, fontSize: 12 },
  chipOpen: { color: C.accent, fontSize: 13 },

  stack: { gap: 6 },

  tiles: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, maxWidth: '92%', alignSelf: 'flex-start' },
  tilesMine: { alignSelf: 'flex-end', justifyContent: 'flex-end' },
  tile: { width: 128 },
  tileImg: {
    width: 128,
    height: 128,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: C.border,
    backgroundColor: C.surface,
  },
  tileDoc: { alignItems: 'center', justifyContent: 'center', gap: 2 },
  tileExt: { color: C.accent, fontSize: 12, fontWeight: '700', fontFamily: mono },
  tilePlay: { color: C.dim, fontSize: 18, marginBottom: 2 },
  tileKb: { color: C.dim, fontSize: 10 },
  tileName: { color: C.dim, fontSize: 11, marginTop: 3, textAlign: 'center' },
  tileNameHero: { textAlign: 'left', marginTop: 5 },
})
