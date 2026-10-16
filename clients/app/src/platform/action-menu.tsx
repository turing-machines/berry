import type {ActionMenuProps} from '../ui/contracts.ts'
import {useEffect, useId, useRef, useState, type KeyboardEvent} from 'react'
import {Ionicons} from '@expo/vector-icons'
import {useTheme} from '../ui/theme.tsx'


/** A contextual command surface. Its caller owns every action and its outcome. */
export function ActionMenu({label, title, groups, trigger: shown}: ActionMenuProps) {
  const {color} = useTheme(), id = useId(), trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false), last = useRef(false)
  const reveal = (end = false) => {last.current = end; setOpen(true)}
  return <>
    <button ref={trigger} type="button" title={shown ? undefined : label} aria-label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
      className="berry-menu-trigger" onClick={() => reveal()} onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {event.preventDefault(); reveal(event.key === 'ArrowUp')}
      }} style={{border: 0, borderRadius: 10, minWidth: 44, height: 44, padding: shown ? '0 8px' : 0, color: color.ink,
        background: open ? color.fill : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, cursor: 'pointer', font: 'inherit'}}>
      {shown ? <>{shown}<Ionicons name="chevron-down" size={14} color={color.secondary} /></> : <Ionicons name="ellipsis-horizontal" size={21} color={color.secondary} />}
    </button>
    {open && <MenuSurface id={id} title={title} groups={groups} trigger={trigger.current!} last={last.current} close={() => setOpen(false)} />}
  </>
}

function MenuSurface({id, title, groups, trigger, last, close}: Pick<ActionMenuProps, 'title' | 'groups'> & {
  id: string; trigger: HTMLButtonElement; last: boolean; close(): void
}) {
  const {color} = useTheme(), ref = useRef<HTMLDialogElement>(null)
  const sections = groups.filter(group => group.length)
  useEffect(() => {
    const menu = ref.current!
    const position = () => {
      const rect = trigger.getBoundingClientRect(), narrow = window.innerWidth < 600, top = window.berry?.chrome ? 56 : 8
      menu.style.width = narrow ? `${window.innerWidth - 24}px` : '288px'
      menu.style.left = narrow ? '12px' : `${Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8,
        rect.left < window.innerWidth / 2 ? rect.left : rect.right - menu.offsetWidth))}px`
      menu.style.top = `${narrow ? Math.max(top, window.innerHeight - menu.offsetHeight - 12)
        : Math.max(top, Math.min(rect.bottom + 6, window.innerHeight - menu.offsetHeight - 8))}px`
    }
    menu.showModal(); position()
    const items = menu.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]')
    items[last ? items.length - 1 : 0]?.focus()
    const observer = new ResizeObserver(position); observer.observe(menu); observer.observe(trigger)
    window.addEventListener('resize', position)
    window.dispatchEvent(new Event('berry:dialog'))
    return () => {
      observer.disconnect(); window.removeEventListener('resize', position); menu.close()
      window.dispatchEvent(new Event('berry:dialog'))
      if (trigger.isConnected) trigger.focus({preventScroll: true})
    }
  }, [trigger, last])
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
  return <dialog ref={ref} id={id} role="menu" aria-label={title} className="berry-action-menu" onKeyDown={keyboard}
    onCancel={event => {event.preventDefault(); close()}} onClick={event => {
      if (event.target !== event.currentTarget) return
      const rect = event.currentTarget.getBoundingClientRect()
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close()
    }} style={{position: 'fixed', margin: 0, padding: 6, boxSizing: 'border-box', maxWidth: 'calc(100vw - 24px)', maxHeight: window.berry?.chrome ? 'calc(100dvh - 72px)' : 'calc(100dvh - 24px)',
      border: `1px solid ${color.border}`, borderRadius: 14, background: color.surface, color: color.ink,
      fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',
      boxShadow: `0 12px 36px ${color.shadow}`, overflowY: 'auto'}}>
    {sections.map((group, index) => <div role="group" key={index}>
      {index > 0 && <div role="separator" style={{height: 1, background: color.border, margin: '5px 6px'}} />}
      {group.map(action => <button type="button" role={action.selected === undefined ? 'menuitem' : 'menuitemcheckbox'}
        aria-checked={action.selected} tabIndex={-1} key={action.label} aria-label={action.label} aria-disabled={action.disabled || undefined}
        onClick={() => {if (!action.disabled) {close(); action.onPress()}}}
        className="berry-menu-item" style={{display: 'flex', alignItems: 'center', gap: 10, width: '100%', minHeight: 44, padding: '8px 10px',
          border: 0, borderRadius: 8, background: 'transparent', color: color.ink, font: 'inherit', fontSize: 14, textAlign: 'left',
          opacity: action.disabled ? 0.45 : 1, cursor: action.disabled ? 'default' : 'pointer'}}>
        <Ionicons name={action.icon} size={18} color={color.secondary} />
        <span style={{flex: 1}}>{action.label}</span>
        {action.selected && <Ionicons name="checkmark" size={18} color={color.accent} />}
      </button>)}
    </div>)}
  </dialog>
}
