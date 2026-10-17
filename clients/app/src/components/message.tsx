import {View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type { Json } from '../../../../machine/memory/value.ts'
import { Gallery, type MediaPart } from './attachments.tsx'
import { useStyle } from '../ui/style.tsx'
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
import {isMediaPart, readContent} from '../../../../machine/ports/content.ts'
import {draftOf} from '../conversation.ts'
import {QuoteBubble} from './quote-bubble.tsx'

export function Message({ value, mine, provisional = false, inert = false, onOpen, renderSurface, api, source }: { value: Json; mine: boolean; provisional?: boolean; inert?: boolean; api?:Api; source?:OutputSource|undefined; onOpen(parts: readonly MediaPart[], index: number): void; renderSurface?(source: SurfaceReference, index: number, onReady?:()=>void): ReactNode }) {
  if (inert) return <MessageBody value={value} mine={mine} provisional={false} inert onOpen={onOpen} />
  if(!mine && api && source && renderSurface && isObject(value) && value.type==='ui.presentation')return <InlineUI api={api} source={source} text={JSON.stringify(value)} provisional={false} renderSurface={renderSurface}
    renderText={text=><Message value={text} mine={false} onOpen={onOpen}/>}/>
  const inline = !mine && typeof value === 'string' ? fencedCode(value, 'spec') : undefined
  const {presentation} = messageContent(value, mine)
  if (presentation && !provisional && renderSurface) return <FeedContent gap={8}>{presentation.presentation.map((item, index) => 'text' in item
    ? <Message key={index} value={item.text} mine={false} onOpen={onOpen} />
    : <Fragment key={index}>{renderSurface!(item, index)}</Fragment>)}</FeedContent>
  // These slots keep their component identity when a stream gains a card or
  // attachments. Admitting another content kind never replaces existing prose.
  return <FeedContent gap={8}>
    <MessageBody value={inline ? inline.before : value} mine={mine} provisional={provisional} onOpen={onOpen}/>
    {inline && api && source && renderSurface && typeof value==='string' && <InlineUI api={api} source={source} text={value} provisional={provisional} renderSurface={renderSurface}/>}
    {inline && <MessageBody value={inline.after} mine={mine} provisional={provisional} onOpen={onOpen}/>}
  </FeedContent>
}

function MessageBody({value,mine,provisional,inert=false,onOpen}: {value:Json;mine:boolean;provisional:boolean;inert?:boolean;onOpen(parts:readonly MediaPart[],index:number):void}) {
  const {color, radius, scaled}=useStyle()
  const retained = inert ? readContent(value) : undefined
  const {text,parts}=inert ? {text: retained ? retained.parts.filter(part => 'text' in part).map(part => part.text).join('\n')
    : typeof value === 'string' ? value : JSON.stringify(value), parts: retained?.parts ?? []} : messageContent(value,mine)
  const media = parts.filter(isMediaPart)
  // A person's message shows the quotes it answers above what they typed, as in messengers.
  const own = mine ? draftOf(parts.length ? {parts} as unknown as Json : text) : undefined
  const said = own ? own.text : text, quotes = own ? own.parts.flatMap(part => 'text' in part ? [part.text] : []) : []
  const bubble = !!said && <View testID="message-bubble" style={{ maxWidth: mine ? '80%' : '100%', opacity: mine && provisional ? 0.72 : 1, borderRadius: radius(18), ...(mine ? { borderBottomRightRadius: radius(5) } : { borderBottomLeftRadius: radius(5) }),
      paddingHorizontal: scaled(14), paddingVertical: scaled(9), backgroundColor: mine ? color.bubbleOut : color.bubbleIn, zIndex: 1 }}>
      {mine ? <Text selectable style={{ fontSize: scaled(15), lineHeight: scaled(23), color: color.bubbleOutInk }}>{said}</Text> : <Prose text={text} />}
    </View>
  return <FeedContent>
    {/* The quotes a message answers sit right above it, each overlapped by the next. */}
    {quotes.length ? <FeedContent gap={0}>{quotes.map((quote, index) => <QuoteBubble key={index} text={quote} />)}{bubble}</FeedContent> : bubble}
    {!!media.length && <Gallery parts={media} onOpen={index => onOpen(media, index)} />}
  </FeedContent>
}
