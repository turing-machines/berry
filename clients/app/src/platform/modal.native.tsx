import {Modal as NativeModal, BackHandler, Pressable, View} from 'react-native'
import {useEffect, useRef} from 'react'
import {SafeAreaView} from 'react-native-safe-area-context'
import type {DialogProps} from '../ui/contracts.ts'
import {useStyle} from '../ui/style.tsx'

export function useDismiss(close: () => void, enabled: boolean) {
  const ref = useRef<View>(null)
  useEffect(() => {if (enabled) ref.current?.focus()}, [enabled])
  useEffect(() => {
    if (!enabled) return
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {close(); return true})
    return () => subscription.remove()
  }, [close, enabled])
  return ref
}

export function Modal({close, children, wide, maxWidth, fullscreen}: DialogProps & {fullscreen?: boolean}) {
  const {color, scaled, radius} = useStyle()
  return <NativeModal transparent visible onRequestClose={close} animationType="none">
    <SafeAreaView style={{flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'center', padding: scaled(16)}}>
      <Pressable accessible={false} onPress={close} style={{position: 'absolute', inset: 0}} />
      <View accessibilityViewIsModal style={{...(fullscreen ? {flex: 1} : {maxHeight: '90%'}), width: '100%', maxWidth: fullscreen ? undefined : maxWidth ?? (wide ? 1100 : 520),
        alignSelf: 'center', backgroundColor: color.surface, borderRadius: radius(fullscreen ? 12 : 20), overflow: 'hidden'}}>{children}</View>
    </SafeAreaView>
  </NativeModal>
}
