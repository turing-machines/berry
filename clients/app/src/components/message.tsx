import { Text, View } from 'react-native'
import { readContent } from '../../../../machine/ports/content.ts'
import type { Json } from '../../../../machine/memory/value.ts'
import { Gallery, type MediaPart } from './attachments.tsx'
import { useTheme } from '../theme.tsx'
import type { ReactNode } from 'react'
import { readPresentation, type SurfaceReference } from '../../../../machine/ui/content.ts'

export function Message({ value, mine, provisional = false, onOpen, renderSurface }: { value: Json; mine: boolean; provisional?: boolean; onOpen(parts: readonly MediaPart[], index: number): void; renderSurface?(source: SurfaceReference, index: number): ReactNode }) {
  const { color } = useTheme()
  let presentation
  try { if (!mine && !provisional && renderSurface) presentation = readPresentation(value) } catch { /* Invalid structured output stays visible. */ }
  if (presentation) return <View style={{width: '100%', gap: 8}}>{presentation.presentation.map((item, index) => 'text' in item
    ? <Message key={index} value={item.text} mine={false} onOpen={onOpen} />
    : <View key={index}>{renderSurface!(item, index)}</View>)}</View>
  let parts
  try { parts = readContent(value)?.parts } catch { /* Structured output is still shown even when it is not media. */ }
  const text = parts ? parts.flatMap(part => 'text' in part ? [part.text] : []).join('\n') : typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  const media = (parts ?? []).filter((part): part is MediaPart => !('text' in part))
  return <View style={{ alignSelf: mine ? 'flex-end' : 'flex-start', maxWidth: '92%', gap: 6, minWidth: media.length ? 230 : undefined, opacity: mine && provisional ? 0.72 : 1 }}>
    {!!text && <View style={{ borderRadius: 18, ...(mine ? { borderBottomRightRadius: 5 } : { borderBottomLeftRadius: 5 }),
      paddingHorizontal: 14, paddingVertical: 9, backgroundColor: mine ? color.bubbleOut : color.bubbleIn }}>
      <Text selectable style={{ fontSize: 15, lineHeight: 22, color: mine ? color.bubbleOutInk : color.bubbleInInk }}>{text}</Text>
    </View>}
    {!!media.length && <Gallery parts={media} onOpen={index => onOpen(media, index)} />}
  </View>
}
