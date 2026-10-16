import type {ActionMenuProps, MenuAction} from '../ui/contracts.ts'
import {useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode, type Ref, type RefObject} from 'react'
import type {View} from 'react-native'
import {Icon} from '../ui/icon.tsx'
import {useTheme} from '../ui/theme.tsx'

/** The app's one dropdown menu: a compact list anchored to the control that
 * opens it. Its caller owns every action and its outcome. */
export function ActionMenu({label, title, groups, header, trigger}: ActionMenuProps) {
  const {color} = useTheme(), id = useId(), anchor = useRef<HTMLElement>(null)
  const [open, setOpen] = useState<'first' | 'last'>()
  const control = typeof trigger === 'function'
    ? trigger({anchor: anchor as unknown as Ref<View>, expanded: !!open, open: () => setOpen('first')})
    : <button ref={anchor as RefObject<HTMLButtonElement>} type="button" aria-label={label} aria-haspopup="menu" aria-expanded={!!open} aria-controls={open ? id : undefined}
      className="berry-menu-trigger" onClick={() => setOpen('first')} onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {event.preventDefault(); setOpen(event.key === 'ArrowUp' ? 'last' : 'first')}
      }} style={{border: 0, borderRadius: 8, minWidth: 32, height: 32, padding: '0 6px 0 8px', color: color.ink,
        background: open ? color.fill : 'transparent', display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', font: 'inherit', maxWidth: '100%'}}>
      {trigger}<Icon name="chevron-down" size={13} color={color.muted} />
    </button>
  return <>
    {control}
    {open && <MenuSurface id={id} title={title} groups={groups} header={header} anchor={anchor.current!} focus={open} close={() => setOpen(undefined)} />}
  </>
}

function MenuSurface({id, title, groups, header, anchor, focus, close}: {
  id: string; title: string; groups: readonly (readonly MenuAction[])[]; header: ReactNode; anchor: HTMLElement; focus: 'first' | 'last'; close(): void
}) {
  const {color} = useTheme(), ref = useRef<HTMLDialogElement>(null), description = useId()
  const sections = groups.filter(group => group.length)
  useEffect(() => {
    const menu = ref.current!
    // Below its control unless only above has room, aligned with the control's
    // nearer edge. The native window bar drags the window wherever it lies, so
    // a menu never reaches under it.
    const place = () => {
      const rect = anchor.getBoundingClientRect(), edge = 8, width = menu.offsetWidth, height = menu.offsetHeight
      const top = window.berry?.chrome ? (document.getElementById('window-bar')?.getBoundingClientRect().bottom ?? 0) + 4 : edge
      const start = rect.left + width <= window.innerWidth - edge ? rect.left : rect.right - width
      menu.style.left = `${Math.max(edge, Math.min(window.innerWidth - width - edge, start))}px`
      const below = rect.bottom + 4, above = rect.top - 4 - height
      menu.style.top = `${below + height <= window.innerHeight - edge || above < top
        ? Math.max(top, Math.min(below, window.innerHeight - height - edge)) : above}px`
      menu.style.maxHeight = `${window.innerHeight - top - edge}px`
    }
    menu.showModal(); place()
    const items = menu.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]')
    items[focus === 'last' ? items.length - 1 : 0]?.focus()
    const observer = new ResizeObserver(place); observer.observe(menu); observer.observe(anchor)
    window.addEventListener('resize', place)
    window.dispatchEvent(new Event('berry:dialog'))
    return () => {
      observer.disconnect(); window.removeEventListener('resize', place); menu.close()
      window.dispatchEvent(new Event('berry:dialog'))
      if (anchor.isConnected) anchor.focus({preventScroll: true})
    }
  }, [anchor, focus])
  const keyboard = (event: KeyboardEvent<HTMLDialogElement>) => {
    const items = [...ref.current!.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]')]
    const index = items.indexOf(document.activeElement as HTMLButtonElement)
    let next: number | undefined
    if (event.key === 'ArrowDown') next = (index + 1) % items.length
    if (event.key === 'ArrowUp') next = (index + items.length - 1) % items.length
    if (event.key === 'Home') next = 0
    if (event.key === 'End') next = items.length - 1
    if (event.key.length === 1 && /\S/.test(event.key) && !event.ctrlKey && !event.metaKey && !event.altKey) {
      next = items.findIndex((item, offset) => offset > index && item.getAttribute('aria-label')?.toLowerCase().startsWith(event.key.toLowerCase()))
      if (next < 0) next = items.findIndex(item => item.getAttribute('aria-label')?.toLowerCase().startsWith(event.key.toLowerCase()))
    }
    if (next !== undefined && next >= 0) {event.preventDefault(); items[next]?.focus()}
    // Restore the trigger while retaining the browser's ordinary Tab movement.
    if (event.key === 'Tab') close()
  }
  return <dialog ref={ref} id={id} role="menu" aria-label={title} aria-describedby={header ? description : undefined} className="berry-action-menu" onKeyDown={keyboard}
    onCancel={event => {event.preventDefault(); close()}} onClick={event => {
      if (event.target !== event.currentTarget) return
      const rect = event.currentTarget.getBoundingClientRect()
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close()
    }} style={{position: 'fixed', margin: 0, padding: 4, boxSizing: 'border-box', width: 'max-content', minWidth: 168,
      maxWidth: 'min(280px, calc(100vw - 16px))', overflowY: 'auto',
      border: `1px solid ${color.border}`, borderRadius: 10, background: color.surface, color: color.ink,
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif', fontSize: 13,
      boxShadow: `0 6px 20px ${color.shadow}`}}>
    {!!header && <div id={description} style={{display: 'flex', flexDirection: 'column', gap: 2, padding: '6px 8px', maxWidth: 248}}>{header}</div>}
    {sections.map((group, index) => <div role="group" key={index}>
      {(index > 0 || !!header) && <div role="separator" style={{height: 1, background: color.border, margin: '4px 6px'}} />}
      {group.map(action => <button type="button" role={action.selected === undefined ? 'menuitem' : 'menuitemcheckbox'}
        aria-checked={action.selected} tabIndex={-1} key={action.label} aria-label={action.label} aria-disabled={action.disabled || undefined}
        onClick={() => {if (!action.disabled) {close(); action.onPress()}}}
        className="berry-menu-item" style={{display: 'flex', alignItems: 'center', gap: 8, width: '100%', padding: '0 8px',
          border: 0, borderRadius: 6, background: 'transparent', color: color.ink, font: 'inherit', textAlign: 'left',
          opacity: action.disabled ? 0.45 : 1, cursor: action.disabled ? 'default' : 'pointer'}}>
        <Icon name={action.icon} size={15} color={color.secondary} />
        <span style={{flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>{action.label}</span>
        {action.selected && <Icon name="check" size={14} color={color.accent} />}
      </button>)}
    </div>)}
  </dialog>
}
