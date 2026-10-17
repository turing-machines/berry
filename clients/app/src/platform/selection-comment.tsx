import {createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ContextType} from 'react'
import {Platform, View, type TextStyle} from 'react-native'
import {Text, TextInput} from '../ui/text.tsx'
import type {AreaCommentProps, SelectionCommentProps} from './contracts.ts'
import {canSend, unsupportedAttachments, unsupportedText, type Conversation} from '../conversation.ts'
import {inlineAttachment} from '../attachment.ts'
import {inlined, type Part} from '../../../../machine/ports/content.ts'
import {withProvenance, type Provenance} from '../../../../machine/ports/annotation.ts'
import {Button} from '../ui/button.tsx'
import {ToolbarControls} from '../ui/control-density.tsx'
import {useStyle} from '../ui/style.tsx'
import {pageArea, type Machine, type Served} from '../annotation.ts'
import {fields, selectionProvenance, shownFile} from './selection-source.ts'

type Area = Readonly<{x: number; y: number; width: number; height: number}>
// What a person selected to comment on: text they marked, or an area of what
// they see, with where it came from when that is known.
type Selected = Readonly<{kind: 'text'; text: string; provenance?: Provenance}> | Readonly<{kind: 'image'; image: Blob; provenance?: Provenance}>
// A surface offers what is selected, where it is on screen, whether it already
// frames it, and how to clear it once the comment is sent or cancelled. A host
// shows one offer at a time.
type Offer = Readonly<{selected: Selected; anchor: Area; framed: boolean; clear(): void; range?: Range}>
// The dialog's side that adjoins the selection's frame.
type Side = 'top' | 'bottom' | 'left' | 'right'

// A selection's frame lies outside it with a pixel to spare, so a capture of
// the area never holds it. The comment dialog shares the frame's border.
const edge = 2
const frameOf = (area: Area): Area => ({x: area.x - edge - 1, y: area.y - edge - 1, width: area.width + 2 * edge + 2, height: area.height + 2 * edge + 2})
const frameStyle = (accent: string) => ({boxSizing: 'border-box', border: `${edge}px solid ${accent}`, pointerEvents: 'none',
  boxShadow: '0 0 0 1px rgb(255 255 255 / 80%)'} as const)

// A host offers what is selected in it, naming sources on its machine.
const Host = createContext<Readonly<{offer(offer: Offer): void; machine?: Machine | undefined; served?: Served | undefined}> | undefined>(undefined)
const highlight = 'berry-comment'
const sameRange = (a: Range, b: Range) => a.startContainer === b.startContainer && a.startOffset === b.startOffset
  && a.endContainer === b.endContainer && a.endOffset === b.endOffset
const failure = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback
const font = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif'

/** The one owner of commenting on a selection. Text marked anywhere inside it,
 * outside fields and nested hosts, and areas chosen with its area tool become
 * one dialog, which sends its comment with the selection as an ordinary message
 * of its conversation, or adds both to the conversation's draft. */
export function SelectionComment({conversation, machine, served, children}: SelectionCommentProps) {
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
      const provenance = selectionProvenance(range, machine)
      present({selected: {kind: 'text', text, ...provenance && {provenance}}, anchor: range.getBoundingClientRect(), framed: false, range: marked, clear: () => {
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
  }, [conversation, machine, present])
  const host = useMemo(() => conversation ? {offer: present, machine, served} : undefined, [conversation, machine, served, present])
  return <Host.Provider value={host}>
    <View ref={root} {...{dataSet: {selectionComment: ''}}} style={{flex: 1, minWidth: 0, minHeight: 0}}>{children}</View>
    {offer && conversation && <CommentDialog key={offer.key} offer={offer.value} conversation={conversation} close={dismiss} />}
  </Host.Provider>
}

// The comment dialog is the frame's own field: it adjoins the frame below it,
// or above or beside it when there is no room, sharing its border, with square
// corners where they meet. Its field takes the focus at once, for text and areas
// alike, so typing starts the comment; the marked text stays highlighted, and
// copying with nothing marked in the field still copies it. Send, or Enter,
// sends the selection with the comment at once; Add to message stages both in
// the conversation's draft, beside what it already holds.
function CommentDialog({offer, conversation, close}: {offer: Offer; conversation: Conversation; close(): void}) {
  const {color, scaled, radius, shadow} = useStyle(), surface = useRef<HTMLDivElement>(null), input = useRef<TextInput>(null)
  const state = useSyncExternalStore(conversation.subscribe, conversation.snapshot)
  const [comment, setComment] = useState(''), [sending, setSending] = useState(false), [error, setError] = useState('')
  const [side, setSide] = useState<Side>('top')
  const {selected} = offer, frame = frameOf(offer.anchor)
  // The rules the composer follows decide whether the selection can be sent or staged now.
  const probe: Part = selected.kind === 'image' ? {mediaType: selected.image.type, raw: ''} : {text: selected.text}
  const refused = unsupportedAttachments(state, [probe])
  const ready = !sending && canSend(state, {text: comment, parts: [probe]})
  const stageable = !sending && !refused && state.status !== 'closed' && !state.selecting && !!state.agent?.conversation
  // The selection as the part a message carries: quoted text, or the captured
  // area as an image, in the message or retained first, saying where it came from.
  const part = async (): Promise<Part> => withProvenance(selected.kind === 'text' ? {text: selected.text}
    : inlined(selected.image.size, selected.image.type) ? await inlineAttachment(selected.image, 'selection.png')
    : await conversation.retainAttachment(selected.image, 'selection.png'), selected.provenance)
  const commit = async (send: boolean) => {
    if (!(send ? ready : stageable)) return
    setSending(true); setError('')
    try {
      const selection = await part()
      close()
      if (send) {await conversation.send({text: comment, parts: [selection]}); return}
      await conversation.stage([selection])
      const draft = conversation.snapshot().draft, text = comment.trim()
      if (text) await conversation.edit({...draft, text: [draft.text.trim(), text].filter(Boolean).join('\n')})
    } catch (error) {setError(failure(error, send ? 'The comment could not be sent' : 'The selection could not be added to the message')); setSending(false)}
  }
  useLayoutEffect(() => {
    const element = surface.current!, margin = 8
    element.showPopover()
    const place = () => {
      const width = Math.min(innerWidth - 2 * margin, Math.max(240, Math.min(420, frame.width)))
      element.style.width = `${width}px`
      const height = element.offsetHeight, along = Math.max(margin, Math.min(innerWidth - width - margin, frame.x))
      const across = Math.max(margin, Math.min(innerHeight - height - margin, frame.y))
      const below = frame.y + frame.height - edge, above = frame.y + edge - height
      const right = frame.x + frame.width - edge, left = frame.x + edge - width
      const [touching, x, y]: [Side, number, number] = below + height <= innerHeight - margin ? ['top', along, below]
        : above >= margin ? ['bottom', along, above]
        : right + width <= innerWidth - margin ? ['left', right, across]
        : left >= margin ? ['right', left, across]
        : ['top', along, innerHeight - height - margin]
      element.style.left = `${x}px`; element.style.top = `${y}px`
      setSide(touching)
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(element)
    window.addEventListener('resize', place)
    input.current?.focus()
    return () => {observer.disconnect(); window.removeEventListener('resize', place); if (element.isConnected) element.hidePopover()}
  }, [offer])
  useEffect(() => {
    const element = surface.current!
    // Pressing on the marked text may start dragging it into a message; the
    // dialog then closes once the drag ends. Pressing anywhere else closes it.
    const marked = (event: PointerEvent) => [...offer.range?.getClientRects() ?? []]
      .some(rect => event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom)
    const away = (event: PointerEvent) => {if (!(event.target instanceof Node && element.contains(event.target)) && !marked(event)) close()}
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {event.preventDefault(); close(); return}
      // A printable key typed outside any field starts the comment.
      const target = event.target instanceof Element ? event.target : undefined
      if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing
        && !target?.closest(fields) && !element.contains(target ?? null)) input.current?.focus()
    }
    const copy = (event: ClipboardEvent) => {
      const field = event.target
      if (offer.selected.kind !== 'text' || !(field instanceof HTMLTextAreaElement) || field.selectionStart !== field.selectionEnd || !event.clipboardData) return
      event.clipboardData.setData('text/plain', offer.selected.text)
      event.preventDefault()
    }
    document.addEventListener('pointerdown', away, true)
    document.addEventListener('dragend', close, true)
    window.addEventListener('keydown', key, true)
    element.addEventListener('copy', copy)
    return () => {
      document.removeEventListener('pointerdown', away, true); document.removeEventListener('dragend', close, true); window.removeEventListener('keydown', key, true)
      element.removeEventListener('copy', copy)
    }
  }, [close, offer])
  const round = (one: Side, other: Side) => side === one || side === other ? 0 : radius(12)
  return <div ref={surface} popover="manual" role="dialog" aria-label="Comment on selection" data-testid="selection-comment" data-side={side}
    style={{position: 'fixed', inset: 'auto', margin: 0, padding: scaled(2), boxSizing: 'border-box', overflow: 'visible',
      border: `${edge}px solid ${color.accent}`, background: color.surface, color: color.ink, boxShadow: shadow(6, 18),
      borderTopLeftRadius: round('top', 'left'), borderTopRightRadius: round('top', 'right'),
      borderBottomLeftRadius: round('bottom', 'left'), borderBottomRightRadius: round('bottom', 'right')}}>
    {/* Selected text has no frame of its own; the dialog draws it. */}
    {!offer.framed && <div data-testid="selection-frame" style={{...frameStyle(color.accent), position: 'fixed', left: frame.x, top: frame.y, width: frame.width, height: frame.height}} />}
    <View style={{flexDirection: 'row', alignItems: 'flex-end', gap: scaled(2)}}>
      <TextInput ref={input} accessibilityLabel="Comment" multiline value={comment} onChangeText={setComment} placeholder="Comment" placeholderTextColor={color.muted}
        onKeyPress={event => {
          const key = event.nativeEvent as {key?: string; shiftKey?: boolean; isComposing?: boolean}
          if (key.key === 'Enter' && !key.shiftKey && !key.isComposing) {event.preventDefault(); void commit(true)}
        }}
        style={[{flex: 1, minWidth: 0, minHeight: scaled(28), maxHeight: scaled(96), fontSize: scaled(13), lineHeight: scaled(18), color: color.ink, paddingHorizontal: scaled(6), paddingVertical: scaled(5),
          backgroundColor: 'transparent'}, Platform.OS === 'web' ? {fieldSizing: 'content'} as TextStyle : {}]} />
      <ToolbarControls>
        <Button label="Cancel" icon="close" compact onPress={close} />
        <Button label="Add to message" icon="add" compact disabled={!stageable} onPress={() => {void commit(false)}} />
        <Button label="Send" icon="send" compact primary disabled={!ready} onPress={() => {void commit(true)}} />
      </ToolbarControls>
    </View>
    {(refused || !!error) && <Text accessibilityRole="alert" style={{color: color.danger, fontSize: scaled(11), paddingHorizontal: scaled(6), paddingBottom: scaled(3)}}>
      {error || unsupportedText}</Text>}
  </div>
}

// Where an area is: on a page a frame shows, the page's address, the area in
// the page's own CSS pixels, the element at its centre, as the page reports them
// through the desktop, and the workspace file serving the page; on a view of a
// workspace file, that file. Not knowing never holds the comment back.
async function areaProvenance(area: Area, layer: HTMLElement, machine: Machine | undefined, served: Served | undefined): Promise<Provenance | undefined> {
  const x = area.x + area.width / 2, y = area.y + area.height / 2
  const under = document.elementsFromPoint(x, y).filter(element => !layer.contains(element))
  const frame = under.find((element): element is HTMLIFrameElement => element instanceof HTMLIFrameElement)
  if (!frame) return shownFile(under[0], machine)
  const box = frame.getBoundingClientRect()
  const seen = frame.name ? await window.berry?.inspect?.(frame.name, {x: x - box.left, y: y - box.top}).catch(() => null) : null
  const url = seen?.url ?? frame.src
  return pageArea(seen ? {url, title: seen.title} : {url},
    {x: area.x - box.left + (seen?.scrollX ?? 0), y: area.y - box.top + (seen?.scrollY ?? 0), width: area.width, height: area.height}, seen?.element, served?.(url))
}

/** A view's area tool: its button and the layer that selects an area of what
 * the view shows, captured as the person sees it. */
export function AreaComment({children}: AreaCommentProps) {
  const host = useContext(Host), [active, setActive] = useState(false)
  const done = useCallback(() => setActive(false), [])
  const capture = window.berry?.capture
  if (!host || !capture) return children({active: false})
  return children({active, tool: <Button label="Comment on an area" icon="area" compact selected={active} onPress={() => setActive(value => !value)} />,
    overlay: active ? <AreaLayer host={host} capture={capture} done={done} /> : undefined})
}

function AreaLayer({host, capture, done}: {host: NonNullable<ContextType<typeof Host>>; capture(area: Area): Promise<Uint8Array>; done(): void}) {
  const {color, scaled, radius, shadow} = useStyle(), layer = useRef<HTMLDivElement>(null), start = useRef<{x: number; y: number}>(undefined)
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
  // The frame and the shade around it lie outside the area, so the capture
  // holds only what the view shows inside it.
  const frame = area && frameOf(area), box = frame && layer.current?.getBoundingClientRect()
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
      const located = areaProvenance(selected, layer.current!, host.machine, host.served)
      // The capture waits until the window has painted this final frame outside
      // the area: a capture at once can see a frame painted during the drag,
      // inside the area, with its shade. A window that paints nothing, as a
      // minimized one, is captured after a short bound instead.
      const painted = new Promise<void>(resolve => {requestAnimationFrame(() => requestAnimationFrame(() => resolve())); setTimeout(resolve, 250)})
      void painted.then(() => Promise.all([capture(selected), located])).then(([bytes, provenance]) => host.offer({selected: {kind: 'image', image: new Blob([bytes as Uint8Array<ArrayBuffer>], {type: 'image/png'}),
        ...provenance && {provenance}}, anchor: selected, framed: true, clear: done}),
        // A capture that fails keeps the selection and says why; dragging again or Escape goes on.
        error => {setHeld(false); setError(failure(error, 'The area could not be captured'))})
    }}>
    {frame && box ? <div data-testid="selection-frame" style={{...frameStyle(color.accent), position: 'absolute', left: frame.x - box.left, top: frame.y - box.top, width: frame.width, height: frame.height,
      boxShadow: '0 0 0 1px rgb(255 255 255 / 80%), 0 0 0 100vmax rgb(0 0 0 / 28%)'}} />
      : <div style={{position: 'absolute', inset: 0, background: 'rgb(0 0 0 / 12%)', pointerEvents: 'none'}} />}
    {(!frame || !!error) && <div style={{position: 'absolute', inset: 0, display: 'flex', justifyContent: 'center', alignItems: 'flex-start', paddingTop: scaled(12), pointerEvents: 'none'}}>
        <span role={error ? 'alert' : undefined} style={{padding: '6px 12px', borderRadius: radius(999), background: color.surface, color: error ? color.danger : color.secondary, fontSize: scaled(12), fontFamily: font,
          boxShadow: shadow(4, 14)}}>{error || 'Drag to select an area. Esc cancels.'}</span>
      </div>}
  </div>
}
