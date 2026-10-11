import {useLayoutEffect, useRef, type ReactNode} from 'react'

export function FocusRegion({children, focus}: {children: ReactNode; focus(): void}) {
  const node = useRef<HTMLDivElement>(null), callback = useRef(focus)
  callback.current = focus
  useLayoutEffect(() => {
    let frame: number | undefined
    // Focus inside an embedded document does not bubble into React. Observe
    // the containing iframe after the browser has completed the focus change.
    const embedded = () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        frame = undefined
        const root = node.current, target = document.activeElement
        if (root?.getClientRects().length && target instanceof HTMLIFrameElement && root.contains(target)) callback.current()
      })
    }
    window.addEventListener('blur', embedded, true)
    return () => {window.removeEventListener('blur', embedded, true); if (frame !== undefined) cancelAnimationFrame(frame)}
  }, [])
  return <div ref={node} style={{display: 'flex', flex: 1, flexDirection: 'column', minWidth: 0, minHeight: 0}}
    onPointerDown={focus} onFocus={focus}>{children}</div>
}
