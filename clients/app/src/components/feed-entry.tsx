import {createContext, useContext, useState, type ReactNode} from 'react'
import {Icon} from '../ui/icon.tsx'
import {Pressable, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {setStringAsync} from '../platform/clipboard.ts'
import {useStyle} from '../ui/style.tsx'

const Alignment = createContext<'flex-start' | 'flex-end'>('flex-start')
/** The conversation edge of the enclosing entry: start for answers, end for the person's own input. */
export const useEdge = () => useContext(Alignment)

// Nested prose, cards and galleries inherit the entry's edge, including previews.
export function FeedContent({children, gap = 6}: {children: ReactNode; gap?: number}) {
  const alignItems = useContext(Alignment)
  return <View style={{width: '100%', minWidth: 0, alignItems, gap}}>{children}</View>
}

// Prepare a replacement in the same slot without removing its visible content.
// Readiness comes from the renderer, not from receipt of its network metadata.
export function PresentationSlot({previous,ready,children}:{previous:ReactNode;ready:boolean;children:ReactNode}) {
  const hidden={position:'absolute' as const,top:0,left:0,width:'100%' as const,opacity:0,pointerEvents:'none' as const}
  return <View style={{width:'100%',minWidth:0,position:'relative'}}>
    {!ready && <View>{previous}</View>}
    <View aria-hidden={!ready} pointerEvents={ready?'auto':'none'} style={ready?{width:'100%'}:hidden}>{children}</View>
  </View>
}

// Time and copy belong to the message under the pointer or focus, like a
// message's details in Messages; a delivery status always shows. The line
// keeps its place, so revealing it never moves the conversation.
function EntryMetadata({at, text, status, near}: {at?: number | undefined; text?: string | undefined; status?: string | undefined; near: boolean}) {
  const {color, scaled, radius} = useStyle(), [result, setResult] = useState(''), [focused, setFocused] = useState(false)
  const quiet = {opacity: near || focused || result ? 1 : 0}
  const copy = async () => {
    try {setResult(await setStringAsync(text!) ? 'Copied' : 'Select the message to copy it.')}
    catch {setResult('Could not copy. Select the message to copy it.')}
  }
  return <View testID="message-metadata" style={{flexDirection: 'row', alignItems: 'center', gap: scaled(4), minHeight: scaled(18)}}>
    {at !== undefined && <Text testID="message-time" style={{fontSize: scaled(11), lineHeight: scaled(16), color: color.muted, ...quiet}}>{new Date(at).toLocaleTimeString(undefined, {hour: '2-digit', minute: '2-digit'})}</Text>}
    {!!status && <Text style={{fontSize: scaled(11), lineHeight: scaled(16), color: color.muted}}>{status}</Text>}
    {!!text && <Pressable accessibilityRole="button" accessibilityLabel="Copy message" hitSlop={8} onPress={() => {void copy()}}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
      style={({pressed}) => ({width: scaled(18), height: scaled(18), borderRadius: radius(3), alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? color.fill : 'transparent', ...quiet})}>
      <Icon name="copy" size={13} color={color.muted} />
    </Pressable>}
    {!!result && <Text accessibilityLiveRegion="polite" style={{fontSize: scaled(11), lineHeight: scaled(16), color: color.secondary}}>{result}</Text>}
  </View>
}

export function FeedEntry({mine = false, at, text, status, children}: {
  mine?: boolean; at?: number | undefined; text?: string | undefined; status?: string | undefined; children: ReactNode
}) {
  const {scaled} = useStyle(), edge = mine ? 'flex-end' : 'flex-start', [near, setNear] = useState(false)
  return <Alignment.Provider value={edge}>
    <View testID="feed-entry" {...{dataSet: {role: mine ? 'user' : 'assistant'}}} onPointerEnter={() => setNear(true)} onPointerLeave={() => setNear(false)}
      style={{width: '100%', minWidth: 0, alignItems: edge, gap: scaled(4)}}>
      <View testID="message-content" style={{width: '100%', minWidth: 0}}>{children}</View>
      {(at !== undefined || status || text) && <EntryMetadata at={at} text={text} status={status} near={near} />}
    </View>
  </Alignment.Provider>
}
