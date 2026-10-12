import { Text, View } from 'react-native'
import type { Json } from '../../../../machine/memory/value.ts'
import { Gallery, type MediaPart } from './attachments.tsx'
import { useTheme } from '../ui/theme.tsx'
import {Fragment, type ReactNode} from 'react'
import {FeedContent} from './feed-entry.tsx'
import {type SurfaceReference} from '../../../../machine/ui/content.ts'
import {messageContent} from '../message-content.ts'
import type {Api} from '../../../shared/api.ts'
import type {OutputSource} from '../../../../server/protocol.ts'
import {InlineUI} from './inline-ui.tsx'
import {Prose} from '../platform/prose'
import {isObject} from '../../../../utils/object.ts'
import {fencedCode} from '../../../../utils/markdown.ts'

export function Message({ value, mine, provisional = false, onOpen, renderSurface, api, source }: { value: Json; mine: boolean; provisional?: boolean; api?:Api; source?:OutputSource|undefined; onOpen(parts: readonly MediaPart[], index: number): void; renderSurface?(source: SurfaceReference, index: number): ReactNode }) {
  const { color } = useTheme()
  if(!mine && api && source && renderSurface && isObject(value) && value.type==='ui.presentation')return <InlineUI api={api} source={source} text={JSON.stringify(value)} provisional={false} renderSurface={renderSurface}
    renderText={text=><Message value={text} mine={false} onOpen={onOpen}/>} fallback={<Text style={{color:color.secondary}}>Work presentation unavailable.</Text>}/>
  const inline = !mine && typeof value === 'string' ? fencedCode(value, 'spec') : undefined
  if(inline && api && source && renderSurface && typeof value==='string')return <InlineUI api={api} source={source} text={value} provisional={provisional} renderSurface={renderSurface}
    renderText={text=><Message value={text} mine={false} onOpen={onOpen}/>}
    fallback={<>{!!inline.before && <Message value={inline.before} mine={false} onOpen={onOpen}/>} {!!inline.after && <Message value={inline.after} mine={false} onOpen={onOpen}/>}</>}/>
  const {text, parts, presentation} = messageContent(value, mine)
  if (presentation && !provisional && renderSurface) return <FeedContent gap={8}>{presentation.presentation.map((item, index) => 'text' in item
    ? <Message key={index} value={item.text} mine={false} onOpen={onOpen} />
    : <Fragment key={index}>{renderSurface!(item, index)}</Fragment>)}</FeedContent>
  const media = parts.filter((part): part is MediaPart => !('text' in part))
  return <FeedContent>
    {!!text && <View testID="message-bubble" style={{ maxWidth: '100%', opacity: mine && provisional ? 0.72 : 1, borderRadius: 18, ...(mine ? { borderBottomLeftRadius: 5 } : { borderBottomRightRadius: 5 }),
      paddingHorizontal: 14, paddingVertical: 9, backgroundColor: mine ? color.bubbleOut : color.bubbleIn }}>
      {mine ? <Text selectable style={{ fontSize: 15, lineHeight: 23, color: color.bubbleOutInk }}>{text}</Text> : <Prose text={text} />}
    </View>}
    {!!media.length && <Gallery parts={media} onOpen={index => onOpen(media, index)} />}
  </FeedContent>
}
