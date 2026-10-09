import { Text, View } from 'react-native'
import { readContent } from '../../../../machine/ports/content.ts'
import type { Json } from '../../../../machine/memory/value.ts'
import { Gallery, type MediaPart } from './attachments.tsx'
import { useTheme } from '../theme.tsx'
import type { ReactNode } from 'react'
import { readPresentation, type SurfaceReference } from '../../../../machine/ui/content.ts'
import {isObject} from '../../../../utils/object.ts'
import type {Api} from '../../../shared/api.ts'
import type {OutputSource} from '../../../../server/protocol.ts'
import {InlineUI} from './inline-ui.tsx'
import {Prose} from '../platform/prose'

export function Message({ value, mine, provisional = false, onOpen, renderSurface, api, source }: { value: Json; mine: boolean; provisional?: boolean; api?:Api; source?:OutputSource|undefined; onOpen(parts: readonly MediaPart[], index: number): void; renderSurface?(source: SurfaceReference, index: number): ReactNode }) {
  const { color } = useTheme()
  if(!mine && api && source && renderSurface && typeof value==='string' && /(^|\n)```spec\r?\n/.test(value))return <InlineUI api={api} source={source} text={value} provisional={provisional} renderSurface={renderSurface}
    renderText={text=><Message value={text} mine={false} onOpen={onOpen}/>}
    fallback={<Message value={value} mine={false} onOpen={onOpen}/>}/>
  let presentation
  try { if (!mine && !provisional && renderSurface) presentation = readPresentation(value) } catch { /* Invalid structured output stays visible. */ }
  if (presentation) return <View style={{width: '100%', gap: 8}}>{presentation.presentation.map((item, index) => 'text' in item
    ? <Message key={index} value={item.text} mine={false} onOpen={onOpen} />
    : <View key={index}>{renderSurface!(item, index)}</View>)}</View>
  let parts
  try { parts = readContent(value)?.parts } catch { /* Structured output is still shown even when it is not media. */ }
  const answer=mine && isObject(value) && isObject(value.inputResponse) ? value.inputResponse : undefined
  const answerText=answer && typeof answer.question==='string' && typeof answer.text==='string' && Array.isArray(answer.labels) && answer.labels.every(label=>typeof label==='string')
    ? `${answer.question}\n${answer.status==='declined' ? 'Declined' : [...answer.labels,answer.text].filter(Boolean).join(' · ')}` : undefined
  const interaction=mine && isObject(value) && isObject(value.interactionResponse) ? value.interactionResponse : undefined
  const interactionText=interaction?.action==='accept' ? interaction.values ? 'Form submitted' : 'Continue in browser'
    : interaction?.action==='decline' ? 'Request declined' : interaction?.action==='cancel' ? 'Request cancelled' : undefined
  const text = answerText ?? interactionText ?? (parts ? parts.flatMap(part => 'text' in part ? [part.text] : []).join('\n') : typeof value === 'string' ? value : JSON.stringify(value, null, 2))
  const media = (parts ?? []).filter((part): part is MediaPart => !('text' in part))
  return <View style={{ alignSelf: mine ? 'flex-end' : 'flex-start', maxWidth: mine ? '88%' : '100%', width: mine ? undefined : '100%', gap: 6, minWidth: media.length ? 230 : 0, opacity: mine && provisional ? 0.72 : 1 }}>
    {!!text && <View style={{ borderRadius: 18, ...(mine ? { borderBottomRightRadius: 5 } : { borderBottomLeftRadius: 5 }),
      paddingHorizontal: 14, paddingVertical: 9, backgroundColor: mine ? color.bubbleOut : color.bubbleIn }}>
      {mine ? <Text selectable style={{ fontSize: 15, lineHeight: 23, color: color.bubbleOutInk }}>{text}</Text> : <Prose text={text} />}
    </View>}
    {!!media.length && <Gallery parts={media} onOpen={index => onOpen(media, index)} />}
  </View>
}
