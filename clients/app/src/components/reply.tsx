import {useState} from 'react'
import {Pressable, ScrollView, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import type {Reply} from '../reply.ts'
import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'
import {ToolbarControls} from '../ui/control-density.tsx'
import {Icon} from '../ui/icon.tsx'

// How far the reply, or the composer writing it, overlaps the bubble it answers.
const overlap = 10
// A quote shows a few lines until it is opened. Opened in the composer, it
// scrolls within a few more, so the field writing the reply stays in view.
const clamped = 3, drafted = 8

/** The bubble a message replies to, as messengers show it: the quoted text,
 * muted, in its own smaller bubble that the reply overlaps from below, with an
 * arrow beside its last shown line that leads down into the reply. A quote
 * longer than a few lines opens to its full text and closes again; while
 * drafted, it can be removed. The feed and the composer show this one bubble. */
export function QuoteBubble({reply, remove, align = 'flex-end'}: {reply: Reply; remove?: (() => void) | undefined; align?: 'flex-start' | 'flex-end'}) {
  const {color, scaled, radius, font} = useStyle(), [open, setOpen] = useState(false), [lines, setLines] = useState(0)
  // One line of the quote in the style's size; clamping counts these lines.
  const line = scaled(18)
  const quote = reply.quote.trim(), long = lines > clamped, toggle = () => setOpen(value => !value)
  const ink = {color: color.secondary, fontSize: scaled(13), lineHeight: line} as const
  const text = <Text testID="reply-quote" numberOfLines={open ? undefined : clamped} style={ink}>{quote}</Text>
  const body = <View style={{flexDirection: 'row', alignItems: 'flex-end', gap: scaled(6)}}>
    <View testID="reply-arrow" style={{paddingBottom: (line - 14) / 2}}><Icon name="reply" size={14} color={color.secondary} /></View>
    <View style={{flexShrink: 1, minWidth: 0}}>
      {open && remove ? <ScrollView style={{maxHeight: drafted * line}}>{text}</ScrollView> : text}
      {/* The whole quote at the width it is shown, unseen, tells whether the shown one is clamped. */}
      <Text aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" onLayout={event => setLines(Math.round(event.nativeEvent.layout.height / line))}
        style={{...ink, position: 'absolute', top: 0, left: 0, right: 0, opacity: 0, pointerEvents: 'none', userSelect: 'none'}}>{quote}</Text>
    </View>
  </View>
  return <View style={{alignSelf: align, maxWidth: '75%', marginBottom: -scaled(overlap)}}>
    <View testID="quote-bubble" style={{paddingHorizontal: scaled(12), paddingTop: scaled(7), paddingBottom: scaled(7 + overlap), paddingRight: scaled(remove ? 30 : 12), borderRadius: radius(16), backgroundColor: color.border}}>
      {/* In the feed, pressing a long quote opens or closes it too. */}
      {remove || !long ? body : <Pressable focusable={false} onPress={toggle}>{body}</Pressable>}
      {long && <Pressable accessibilityRole="button" onPress={toggle} style={{alignSelf: 'flex-start', marginLeft: scaled(20), marginTop: scaled(2)}}>
        <Text style={{color: color.accent, fontSize: scaled(12), lineHeight: scaled(16), fontWeight: font.weight.semibold}}>{open ? 'Show less' : 'Show more'}</Text>
      </Pressable>}
    </View>
    {remove && <View style={{position: 'absolute', top: scaled(2), right: scaled(2)}}>
      <ToolbarControls><Button label="Remove reply" icon="close" compact onPress={remove} /></ToolbarControls>
    </View>}
  </View>
}
