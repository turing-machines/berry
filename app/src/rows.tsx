import { Pressable, StyleSheet, Text, View } from 'react-native'

import type { Block } from './machine'
import type { Screen } from './screens'
import { SurfaceCard, type Action } from './surface'
import { C, mono } from './theme'

/**
 * One block of a transcript, rendered. Shared by berry's own screen (the
 * main line) and every line's screen — a transcript is the default
 * projection of any line.
 */
export function Row({
  block,
  spec,
  card,
  patch,
  patches,
  version,
  prose,
  screen,
  onOpen,
  onAction,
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
  /** The screen this call spawned, if it spawned one. */
  screen?: Screen
  onOpen: (id: string) => void
  /** The caption that rode with a spec or patch — the model's words stay a bubble. */
  prose?: string
  /** Where a card's intent goes; the caller stamps the provenance. */
  onAction?: (a: Action, data?: Record<string, unknown>) => void
}) {
  const caption = prose ? (
    <View style={[s.bubble, s.assistant]}>
      <Text style={s.text}>{prose}</Text>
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

  if (block.type === 'user')
    return (
      <View style={[s.bubble, s.user]}>
        <Text style={s.text}>{String(block.payload).trim()}</Text>
      </View>
    )

  if (block.type === 'assistant')
    return (
      <View style={[s.bubble, s.assistant]}>
        {/* berry speaks unsigned; 'boot' is berry on tapes from before the name. */}
        {block.by !== 'berry' && block.by !== 'boot' && (
          <Text style={s.byline}>{block.by}</Text>
        )}
        <Text style={s.text}>{String(block.payload).trim()}</Text>
      </View>
    )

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
        {short(block.payload.output, 200)}
      </Text>
    )

  if (block.type === 'mount') {
    const { region, key, value } = block.payload
    // Kernel mounts are the seed landing at boot — real, but routine.
    if (block.by === 'kernel')
      return <Text style={s.trace}>{`· seed ${region}/${key}`}</Text>
    return (
      <Text style={[s.trace, { color: C.accent }]}>
        {value == null ? '⊖ unmounted ' : '⊕ mounted '}
        {region}/{key}
      </Text>
    )
  }

  if (block.type === 'ref')
    return (
      <Text style={[s.trace, { color: C.accent }]}>
        {`⊗ ${block.payload.name} → ${block.payload.at}`}
      </Text>
    )

  return null
}

/**
 * A screen's handle, sitting in the caller's transcript where the call
 * happened — the way a taskbar entry stands for a running program.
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
})
