import {createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore} from 'react'
import {Platform, Text, TextInput, View, type TextStyle} from 'react-native'
import type {AreaCommentProps, SelectionCommentProps} from './contracts.ts'
import {canSend, unsupportedAttachments, type Conversation, type Draft} from '../conversation.ts'
import {commentMessage, type Selected} from '../selection-comment.ts'
import {inlineAttachment, inlined} from '../attachment.ts'
import {Button} from '../ui/button.tsx'
import {useTheme} from '../ui/theme.tsx'

type Area = Readonly<{x: number; y: number; width: number; height: number}>
// A surface offers what is selected, where it is on screen and how to clear it
// once the comment is sent or cancelled. A host shows one offer at a time.
type Offer = Readonly<{selected: Selected; anchor: Area; clear(): void; range?: Range}>

const Host = createContext<((offer: Offer) => void) | undefined>(undefined)
const highlight = 'berry-comment'
const fields = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'
const sameRange = (a: Range, b: Range) => a.startContainer === b.startContainer && a.startOffset === b.startOffset
  && a.endContainer === b.endContainer && a.endOffset === b.endOffset
const failure = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback

/** The one owner of commenting on a selection. Text marked anywhere inside it,
 * outside fields and nested hosts, and areas chosen with its area tool become
 * one dialog, whose comment is sent as an ordinary message of its conversation. */
export function SelectionComment({conversation, children}: SelectionCommentProps) {
  const root = useRef<View>(null), shown = useRef<Offer | undefined>(undefined), offers = useRef(0)
  const [offer, setOffer] = useState<Readonly<{value: Offer; key: number}>>()
  const present = useCallback((next: Offer | undefined) => {
    const previous = shown.current
    shown.current = next
    if (previous && previous !== next) previous.clear()
    setOffer(next && {value: next, key: ++offers.current})
  }, [])
  const dismiss = useCallback(() => present(undefined), [present])
  useEffect(() => {
    if (!conversation) return
    const element = root.current as unknown as HTMLElement
    let timer: ReturnType<typeof setTimeout> | undefined
    // A release may still collapse the selection, as a click inside one does;
    // it is read once that has happened.
    const settle = () => {clearTimeout(timer); timer = setTimeout(() => {
      const selection = document.getSelection()
      if (!selection || selection.isCollapsed || !selection.rangeCount) return
      const range = selection.getRangeAt(0), node = range.commonAncestorContainer
      const owner = node instanceof Element ? node : node.parentElement
      if (!owner || owner.closest('[data-selection-comment]') !== element || owner.closest(fields) || owner.closest('[popover]')) return
      const text = selection.toString(), offered = shown.current
      if (!text.trim() || offered?.range && sameRange(offered.range, range)) return
      // The marked text stays visible while the comment field holds the focus.
      const marked = range.cloneRange(), mark = typeof Highlight === 'undefined' ? undefined : new Highlight(marked)
      if (mark) CSS.highlights.set(highlight, mark)
      present({selected: {kind: 'text', text}, anchor: range.getBoundingClientRect(), range: marked, clear: () => {
        if (mark && CSS.highlights.get(highlight) === mark) CSS.highlights.delete(highlight)
        const current = document.getSelection()
        if (current?.rangeCount && sameRange(current.getRangeAt(0), marked)) current.removeAllRanges()
      }})
    }, 0)}
    const key = (event: KeyboardEvent) => {if (event.shiftKey || event.key === 'Shift') settle()}
    document.addEventListener('pointerup', settle)
    document.addEventListener('keyup', key)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('pointerup', settle)
      document.removeEventListener('keyup', key)
      present(undefined)
    }
  }, [conversation, present])
  return <Host.Provider value={conversation ? present : undefined}>
    <View ref={root} {...{dataSet: {selectionComment: ''}}} style={{flex: 1, minWidth: 0, minHeight: 0}}>{children}</View>
    {offer && conversation && <CommentDialog key={offer.key} offer={offer.value} conversation={conversation} close={dismiss} />}
  </Host.Provider>
}

// The comment dialog sits beside the selection without taking it: marked text
// can still be copied, and typing starts the comment. An area was chosen to be
// commented on, so its dialog takes the focus at once.
function CommentDialog({offer, conversation, close}: {offer: Offer; conversation: Conversation; close(): void}) {
  const {color} = useTheme(), surface = useRef<HTMLDivElement>(null), input = useRef<TextInput>(null)
  const state = useSyncExternalStore(conversation.subscribe, conversation.snapshot)
  const [comment, setComment] = useState(''), [sending, setSending] = useState(false), [error, setError] = useState('')
  const {selected} = offer
  const [picture] = useState(() => selected.kind === 'image' ? URL.createObjectURL(selected.image) : undefined)
  useEffect(() => () => {if (picture) URL.revokeObjectURL(picture)}, [picture])
  // The rule the composer follows decides whether this comment can be sent now.
  const probe: Draft = selected.kind === 'image' ? {text: comment, attachments: [{mediaType: selected.image.type, raw: ''}]} : {text: selected.text, attachments: []}
  const refused = unsupportedAttachments(state, probe.attachments)
  const ready = !sending && canSend(state, probe)
  const send = async () => {
    if (!ready) return
    setSending(true); setError('')
    try {
      const message = await commentMessage(selected, comment, (file, filename) => inlined(file) ? inlineAttachment(file, filename) : conversation.retainAttachment(file, filename))
      close()
      await conversation.send(message)
    } catch (error) {setError(failure(error, 'The comment could not be sent')); setSending(false)}
  }
  useLayoutEffect(() => {
    const element = surface.current!
    element.showPopover()
    const place = () => {
      const {x, y, height} = offer.anchor, margin = 8, gap = 8
      const below = y + height + gap, above = y - gap - element.offsetHeight
      element.style.top = `${below + element.offsetHeight <= innerHeight - margin ? below : above >= margin ? above
        : Math.max(margin, innerHeight - element.offsetHeight - margin)}px`
      element.style.left = `${Math.max(margin, Math.min(innerWidth - element.offsetWidth - margin, x))}px`
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(element)
    window.addEventListener('resize', place)
    if (selected.kind === 'image') input.current?.focus()
    return () => {observer.disconnect(); window.removeEventListener('resize', place); if (element.isConnected) element.hidePopover()}
  }, [offer])
  useEffect(() => {
    const element = surface.current!
    const away = (event: PointerEvent) => {if (!(event.target instanceof Node && element.contains(event.target))) close()}
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {event.preventDefault(); close(); return}
      // A printable key typed outside any field starts the comment.
      const target = event.target instanceof Element ? event.target : undefined
      if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing
        && !target?.closest(fields) && !element.contains(target ?? null)) input.current?.focus()
    }
    document.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', key, true)
    return () => {document.removeEventListener('pointerdown', away, true); window.removeEventListener('keydown', key, true)}
  }, [close])
  return <div ref={surface} popover="manual" role="dialog" aria-label="Comment on selection" data-testid="selection-comment"
    style={{position: 'fixed', inset: 'auto', margin: 0, padding: 10, boxSizing: 'border-box', width: 'min(340px, calc(100vw - 16px))',
      border: `1px solid ${color.border}`, borderRadius: 14, background: color.surface, color: color.ink, boxShadow: `0 12px 36px ${color.shadow}`, overflow: 'visible'}}>
    <View style={{gap: 8}}>
      {picture ? <img src={picture} alt="Selected area" style={{display: 'block', maxWidth: '100%', maxHeight: 96, alignSelf: 'flex-start', borderRadius: 6, border: `1px solid ${color.border}`}} />
        : selected.kind === 'text' && <Text numberOfLines={3} style={{color: color.secondary, fontSize: 12, lineHeight: 17, borderLeftWidth: 2, borderColor: color.border, paddingLeft: 8}}>{selected.text.trim()}</Text>}
      <TextInput ref={input} accessibilityLabel="Comment" multiline value={comment} onChangeText={setComment} placeholder="Add a comment" placeholderTextColor={color.faint}
        onKeyPress={event => {
          const key = event.nativeEvent as {key?: string; shiftKey?: boolean; isComposing?: boolean}
          if (key.key === 'Enter' && !key.shiftKey && !key.isComposing) {event.preventDefault(); void send()}
        }}
        style={[{minHeight: 40, maxHeight: 148, fontSize: 14, lineHeight: 20, color: color.ink, paddingHorizontal: 8, paddingVertical: 9,
          borderWidth: 1, borderColor: color.border, borderRadius: 8, backgroundColor: color.ground}, Platform.OS === 'web' ? {fieldSizing: 'content'} as TextStyle : {}]} />
      {refused && <Text accessibilityRole="alert" style={{color: color.danger, fontSize: 12}}>This agent does not accept images.</Text>}
      {!!error && <Text accessibilityRole="alert" style={{color: color.danger, fontSize: 12}}>{error}</Text>}
      <View style={{flexDirection: 'row', justifyContent: 'flex-end', gap: 6}}>
        <Button label="Cancel" onPress={close} />
        <Button label="Send" icon="arrow-up" primary disabled={!ready} onPress={() => {void send()}} />
      </View>
    </View>
  </div>
}

/** A view's area tool: its button and the layer that selects an area of what
 * the view shows, captured as the person sees it. */
export function AreaComment({children}: AreaCommentProps) {
  const offer = useContext(Host), [active, setActive] = useState(false)
  const done = useCallback(() => setActive(false), [])
  const capture = window.berry?.capture
  if (!offer || !capture) return children({active: false})
  return children({active, tool: <Button label="Comment on an area" icon="scan-outline" compact selected={active} onPress={() => setActive(value => !value)} />,
    overlay: active ? <AreaLayer offer={offer} capture={capture} done={done} /> : undefined})
}

function AreaLayer({offer, capture, done}: {offer(offer: Offer): void; capture(area: Area): Promise<Uint8Array>; done(): void}) {
  const {color} = useTheme(), layer = useRef<HTMLDivElement>(null), start = useRef<{x: number; y: number}>(undefined)
  const [area, setArea] = useState<Area>(), [held, setHeld] = useState(false), [error, setError] = useState('')
  useEffect(() => {
    if (held) return
    const key = (event: KeyboardEvent) => {if (event.key === 'Escape' && !event.defaultPrevented) {event.preventDefault(); done()}}
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [held, done])
  // Areas are whole CSS pixels of the window, the coordinates the capture takes.
  const point = (event: {clientX: number; clientY: number}) => {
    const box = layer.current!.getBoundingClientRect()
    return {x: Math.round(Math.max(box.left, Math.min(box.right, event.clientX))), y: Math.round(Math.max(box.top, Math.min(box.bottom, event.clientY)))}
  }
  const between = (a: {x: number; y: number}, b: {x: number; y: number}): Area =>
    ({x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y)})
  // The frame and the shade around it lie outside the area with a pixel to
  // spare, so the capture holds only what the view shows inside it.
  const box = area && layer.current?.getBoundingClientRect()
  return <div ref={layer} data-testid="area-selection" aria-label="Drag to select an area" style={{position: 'absolute', inset: 0, zIndex: 10, overflow: 'hidden',
    cursor: held ? 'default' : 'crosshair', touchAction: 'none', userSelect: 'none'}}
    onPointerDown={event => {
      if (event.button !== 0 || held) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      start.current = point(event); setError('')
      setArea({...start.current, width: 0, height: 0})
    }}
    onPointerMove={event => {if (start.current) setArea(between(start.current, point(event)))}}
    onPointerUp={event => {
      const from = start.current
      start.current = undefined
      if (!from) return
      const selected = between(from, point(event))
      if (selected.width < 8 || selected.height < 8) {setArea(undefined); return}
      setArea(selected); setHeld(true)
      void capture(selected).then(bytes => offer({selected: {kind: 'image', image: new Blob([bytes as Uint8Array<ArrayBuffer>], {type: 'image/png'})}, anchor: selected, clear: done}),
        error => {setHeld(false); setArea(undefined); setError(failure(error, 'The area could not be captured'))})
    }}>
    {area && box ? <div style={{position: 'absolute', left: area.x - box.left - 3, top: area.y - box.top - 3, width: area.width + 6, height: area.height + 6,
      boxSizing: 'border-box', border: `2px solid ${color.accent}`, pointerEvents: 'none',
      boxShadow: '0 0 0 1px rgb(255 255 255 / 80%), 0 0 0 100vmax rgb(0 0 0 / 28%)'}} />
      : <div style={{position: 'absolute', inset: 0, background: 'rgb(0 0 0 / 12%)', display: 'flex', justifyContent: 'center', alignItems: 'flex-start', paddingTop: 12, pointerEvents: 'none'}}>
        <span role={error ? 'alert' : undefined} style={{padding: '6px 12px', borderRadius: 999, background: color.surface, color: error ? color.danger : color.secondary, fontSize: 12,
          boxShadow: `0 4px 14px ${color.shadow}`}}>{error || 'Drag to select an area. Esc cancels.'}</span>
      </div>}
  </div>
}
