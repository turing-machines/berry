import type {SplitterProps} from '../ui/contracts.ts'
import { useEffect, useRef, useState } from 'react'
import { useStyle } from '../ui/style.tsx'

// The pane's size follows the pointer exactly: moving toward the pane shrinks it.
export function Splitter({ value, min, max, onChange, onDrag, label, controls, pane }: SplitterProps) {
  const { color, scaled, radius } = useStyle()
  const [active, setActive] = useState(false), [near, setNear] = useState(false)
  const start = useRef<{ x: number; value: number; pointer: number } | undefined>(undefined)
  const toward = pane === 'after' ? -1 : 1
  const change = (next: number) => onChange(Math.round(Math.max(min, Math.min(max, next))))
  useEffect(() => {
    const finish = () => { start.current = undefined; setActive(false); onDrag(false) }
    const move = (event: PointerEvent) => {
      const drag = start.current
      if (drag && drag.pointer === event.pointerId && (event.buttons & 1)) {
        onChange(Math.round(Math.max(min, Math.min(max, drag.value + toward * (event.clientX - drag.x)))))
      }
    }
    // Hiding a native Electron guest can release Chromium's pointer capture.
    // Track the same gesture at the window until release, cancellation or blur.
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    window.addEventListener('blur', finish)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      window.removeEventListener('blur', finish)
      onDrag(false)
    }
  }, [min, max, toward, onChange, onDrag])
  return <div role="separator" aria-label={label} aria-orientation="vertical" aria-controls={controls}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={Math.round(value)} aria-valuetext={`${Math.round(value)} pixels`} tabIndex={0}
    style={{ width: scaled(8), flexShrink: 0, cursor: 'col-resize', touchAction: 'none', userSelect: 'none',
      display: 'flex', alignItems: 'center', justifyContent: 'center', background: active ? color.accentSoft : color.ground,
      outlineColor: color.accent }}
    // The grip shows where the panel can be resized only when the pointer or
    // keyboard is there: a resting divider is the panel's edge alone.
    onPointerEnter={() => setNear(true)} onPointerLeave={() => setNear(false)} onFocus={() => setNear(true)} onBlur={() => setNear(false)}
    onPointerDown={event => {
      if (event.button !== 0) return
      event.preventDefault()
      event.currentTarget.focus()
      event.currentTarget.setPointerCapture(event.pointerId)
      start.current = { x: event.clientX, value, pointer: event.pointerId }
      setActive(true); onDrag(true)
    }}
    onKeyDown={event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      change(event.key === 'Home' ? min : event.key === 'End' ? max : value + toward * (event.key === 'ArrowRight' ? 24 : -24))
    }}>
    <div style={{ width: scaled(2), height: scaled(36), borderRadius: radius(2), background: active ? color.accent : near ? color.border : 'transparent', pointerEvents: 'none' }} />
  </div>
}
