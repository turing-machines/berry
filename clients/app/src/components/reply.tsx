import {useState} from 'react'
import {Pressable, Text, View} from 'react-native'
import type {Reply} from '../reply.ts'
import {useTheme} from '../ui/theme.tsx'
import {Button} from '../ui/button.tsx'

/** A quote a message replies to, as messengers show it: an accent bar beside
 * the quoted text. Drafted, it can be removed; sent, it opens to its full text. */
export function ReplyQuote({reply, remove, sent = false}: {reply: Reply; remove?: (() => void) | undefined; sent?: boolean}) {
  const {color} = useTheme(), [open, setOpen] = useState(false)
  const ink = sent ? color.bubbleOutInk : color.secondary
  const frame = {borderLeftWidth: 3, borderLeftColor: sent ? color.bubbleOutInk : color.accent, borderRadius: 6, paddingLeft: 8, paddingVertical: 4,
    backgroundColor: sent ? 'rgba(255, 255, 255, 0.16)' : color.fill} as const
  const quote = <>
    {!!reply.source && <Text numberOfLines={1} style={{color: sent ? color.bubbleOutInk : color.accent, fontSize: 12, fontWeight: '600'}}>{reply.source}</Text>}
    <Text numberOfLines={open ? undefined : remove ? 2 : 3} style={{color: ink, fontSize: 13, lineHeight: 18, opacity: sent ? 0.92 : 1}}>{reply.quote.trim()}</Text>
  </>
  if (remove) return <View testID="reply-quote" style={{...frame, flexDirection: 'row', alignItems: 'center', gap: 4}}>
    <View style={{flex: 1, minWidth: 0}}>{quote}</View>
    <Button label="Remove reply" icon="close" compact onPress={remove} />
  </View>
  return <Pressable testID="reply-quote" accessibilityRole="button" accessibilityLabel={open ? 'Show less of the quote' : 'Show the whole quote'}
    onPress={() => setOpen(value => !value)} style={{...frame, paddingRight: 8, marginBottom: 4}}>{quote}</Pressable>
}
