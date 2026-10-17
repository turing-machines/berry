import { useRef } from 'react'
import {Image, Pressable, View} from 'react-native'
import {TextInput} from '../ui/text.tsx'
import type { BrowserSurfaceProps } from './contracts.ts'

export const embeddedBrowserSupported = false

export function BrowserSurface({ frame, disabled, send, resize }: BrowserSurfaceProps) {
  const size = useRef({ width: 1, height: 1 }), keyboard = useRef<TextInput>(null)
  return <View style={{ flex: 1, backgroundColor: '#fff' }} onLayout={({ nativeEvent: { layout } }) => {
    size.current = layout; resize(Math.round(layout.width), Math.round(layout.height))
  }}>
    <Pressable disabled={disabled || !frame} style={{ flex: 1 }} onPress={({ nativeEvent }) => {
      if (!frame) return
      send({ action: 'click', pageId: frame.pageId, width: frame.width, height: frame.height, button: 'left', count: 1,
        x: nativeEvent.locationX / size.current.width * frame.width, y: nativeEvent.locationY / size.current.height * frame.height })
      keyboard.current?.focus()
    }}>
      {frame && <Image accessibilityLabel="Browser page" source={{ uri: `data:image/jpeg;base64,${frame.data}` }} style={{ flex: 1 }} resizeMode="stretch" />}
    </Pressable>
    <TextInput ref={keyboard} accessibilityLabel="Browser keyboard" editable={!disabled && !!frame} autoCorrect={false} autoCapitalize="none" value=""
      style={{ height: 1, opacity: 0 }} onChangeText={text => { if (frame && text) send({ action: 'text', pageId: frame.pageId, text }) }}
      onKeyPress={({ nativeEvent }) => { if (frame && ['Backspace', 'Enter'].includes(nativeEvent.key)) send({ action: 'key', pageId: frame.pageId, key: nativeEvent.key }) }} />
  </View>
}
