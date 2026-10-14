import {useEffect, useRef} from 'react'
import type {View} from 'react-native'
import type {DialogProps} from '../ui/contracts.ts'
import {useTheme} from '../ui/theme.tsx'

// A docked presentation has no modal focus scope. Do not steal Escape from a
// dialog opened above it; the active modal retains its native cancel behavior.
export function useDismiss(close: () => void, enabled: boolean) {
  const ref = useRef<View>(null)
  useEffect(() => {if (enabled) ref.current?.focus()}, [enabled])
  useEffect(() => {
    if (!enabled) return
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) {
        event.preventDefault(); close()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [close, enabled])
  return ref
}

// One top-layer owner for focus, Escape, backdrop dismissal and native chrome.
export function Modal({title, close, children, edge, wide, maxWidth, fullscreen}: DialogProps & {fullscreen?: boolean}) {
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
  const native = !!window.berry?.chrome
  return <dialog ref={ref} aria-label={title} onCancel={event => {event.preventDefault(); close()}}
    style={{padding: 0, border: `1px solid ${color.border}`, borderRadius: fullscreen ? 12 : 20,
      width: fullscreen ? 'calc(100vw - 32px)' : edge ? 'min(320px, calc(100vw - 104px))' : `min(${maxWidth ?? (wide ? 1100 : 520)}px, calc(100vw - 32px))`,
      height: fullscreen ? `calc(100dvh - ${native ? 80 : 32}px)` : undefined,
      maxWidth: 'none', maxHeight: fullscreen ? 'none' : edge ? 'min(720px, calc(100dvh - 104px))' : `min(720px, calc(100dvh - ${native ? 80 : 48}px))`,
      color: color.ink, background: color.surface, overflow: 'hidden',
      ...(!edge && native ? {top: 48, bottom: 0} : {}),
      ...(edge ? {position: 'fixed', margin: 0, left: edge === 'left' ? 84 : 'auto', right: edge === 'left' ? 'auto' : edge === 'right' ? 84 : 12,
        top: edge === 'top' ? 84 : 'auto', bottom: edge === 'top' ? 'auto' : edge === 'bottom' ? 84 : 12} : {})}}
    onClick={event => {if (event.target === event.currentTarget) {
      const rect = event.currentTarget.getBoundingClientRect()
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close()
    }}}>
    <div style={{display: 'flex', flexDirection: 'column', minHeight: 0, height: fullscreen ? '100%' : undefined, maxHeight: 'inherit'}}>{children}</div>
  </dialog>
}
