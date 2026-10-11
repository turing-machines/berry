import type {DialogProps} from '../ui/contracts.ts'
import {useEffect, useRef} from 'react'
import {ScrollView, Text, View} from 'react-native'
import {useTheme} from '../ui/theme.tsx'
import {Button} from '../ui/button.tsx'


// The browser owns modal focus containment, inert background and Escape. Keep
// this in the top layer so it also sits above embedded application documents.
export function Dialog({title, close, children, edge, wide}: DialogProps) {
  const {color} = useTheme(), ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!, previous = document.activeElement
    dialog.showModal()
    window.dispatchEvent(new Event('berry:dialog'))
    return () => {
      dialog.close()
      window.dispatchEvent(new Event('berry:dialog'))
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({preventScroll: true})
    }
  }, [])
  return <dialog ref={ref} aria-label={title} onCancel={event => {event.preventDefault(); close()}}
    style={{padding: 0, border: `1px solid ${color.border}`, borderRadius: 20, width: edge ? 'min(320px, calc(100vw - 104px))' : `min(${wide ? 1100 : 520}px, calc(100vw - 32px))`,
      maxHeight: edge ? 'min(720px, calc(100dvh - 104px))' : window.berry?.chrome ? 'min(720px, calc(100dvh - 80px))' : 'min(720px, calc(100dvh - 48px))', color: color.ink, background: color.surface,
      ...(!edge && window.berry?.chrome ? {top: 48, bottom: 0} : {}),
      ...(edge ? {position: 'fixed', margin: 0, left: edge === 'left' ? 84 : 'auto', right: edge === 'left' ? 'auto' : edge === 'right' ? 84 : 12,
        top: edge === 'top' ? 84 : 'auto', bottom: edge === 'top' ? 'auto' : edge === 'bottom' ? 84 : 12} : {})}}
    onClick={event => {if (event.target === event.currentTarget) {
      const rect = event.currentTarget.getBoundingClientRect()
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close()
    }}}>
    <View style={{maxHeight: '100%', padding: 16, gap: 12}}>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: 12}}>
        <Text accessibilityRole="header" style={{flex: 1, fontSize: 20, fontWeight: '600', color: color.ink}}>{title}</Text>
        <Button label={`Close ${title.toLowerCase()}`} icon="close-outline" compact onPress={close} />
      </View>
      <ScrollView style={{flexShrink: 1}} contentContainerStyle={{gap: 8, padding: 4}}>{children}</ScrollView>
    </View>
  </dialog>
}
