import {useEffect, useRef, useState} from 'react'
import {Text, View} from 'react-native'
import type {DroppedImage, FileDropProps, PickedFile, WorkspacePath} from './contracts.ts'
import {useTheme} from '../ui/theme.tsx'

// The one format a workspace entry carries while it is dragged.
const entryType = 'application/x-berry-workspace-entry'
const fields = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])'

const entry = (value: unknown): WorkspacePath | undefined => {
  const item = value as Partial<WorkspacePath> | null
  return item && typeof item.resource === 'string' && typeof item.path === 'string' && typeof item.directory === 'boolean'
    ? {resource: item.resource, path: item.path, directory: item.directory} : undefined
}

/** A rendered workspace entry becomes a drag source of that entry. */
export function dragEntry(value: WorkspacePath): (node: unknown) => (() => void) | undefined {
  return node => {
    if (!(node instanceof HTMLElement)) return undefined
    node.draggable = true
    const start = (event: DragEvent) => {
      if (!event.dataTransfer) return
      event.dataTransfer.setData(entryType, JSON.stringify(value))
      event.dataTransfer.setData('text/plain', value.path)
      event.dataTransfer.effectAllowed = 'copy'
    }
    node.addEventListener('dragstart', start)
    return () => {node.removeEventListener('dragstart', start); node.draggable = false}
  }
}

// A dragged image is its page's markup holding one image and no text of its
// own; its description names it when the address cannot, as a data address.
function draggedImage(html: string): DroppedImage | undefined {
  if (!html) return undefined
  const document = new DOMParser().parseFromString(html, 'text/html'), images = document.querySelectorAll('img')
  const image = images.length === 1 && !document.body.textContent?.trim() ? images[0]! : undefined
  return image?.src ? {address: image.src, ...(/\.[a-z0-9]{2,5}$/i.test(image.alt) ? {name: image.alt} : {})} : undefined
}

/** The bytes of an image dragged out of a page: read in place when the address
 * holds them, through the desktop's browser for a web address, and directly
 * where no desktop serves this client. */
export async function imageFile({address, name: given}: DroppedImage): Promise<PickedFile> {
  const url = new URL(address)
  let image: Blob
  if (url.protocol === 'data:' || url.protocol === 'blob:') image = await (await fetch(url)).blob()
  else if (window.berry) {const {bytes, mediaType} = await window.berry.image(url.href); image = new Blob([bytes as Uint8Array<ArrayBuffer>], {type: mediaType})}
  else {
    const response = await fetch(url, {credentials: 'omit'})
    if (!response.ok) throw new Error(`The image could not be read from ${url.host}`)
    image = await response.blob()
  }
  if (!image.type.startsWith('image/')) throw new Error('The dropped item is not an image')
  const name = given ?? (url.protocol === 'data:' ? '' : decodeURIComponent(url.pathname.split('/').pop() ?? ''))
  return {file: image, filename: /\.[a-z0-9]{2,5}$/i.test(name) ? name : `image.${image.type.slice(6).split('+')[0] || 'png'}`}
}

/** The one drop target of a conversation: files from the system, entries from
 * a workspace's files, images and selected text dragged out of a page, shown as
 * a drop zone while they are dragged over. Text moved within a field stays the
 * field's own. */
export function FileDrop({onDrop, children}: FileDropProps) {
  const {color} = useTheme(), root = useRef<View>(null), [over, setOver] = useState(false)
  const [carried, setCarried] = useState<Readonly<{x: number; y: number; label: string}>>()
  const latest = useRef(onDrop)
  latest.current = onDrop
  const enabled = !!onDrop
  useEffect(() => {
    if (!enabled) return
    const element = root.current as unknown as HTMLElement
    // Entering and leaving nested elements pair up; the zone shows while any is entered.
    let depth = 0, source: Element | undefined
    // A drag that starts in this window names where it came from, such as a file's path.
    const start = (event: DragEvent) => {source = event.target instanceof Element ? event.target : event.target instanceof Node ? event.target.parentElement ?? undefined : undefined}
    const end = () => {source = undefined}
    const carries = (event: DragEvent) => !source?.closest(fields)
      && [...event.dataTransfer?.types ?? []].some(type => type === 'Files' || type === entryType || type === 'text/uri-list' || type === 'text/plain')
    const enter = (event: DragEvent) => {if (carries(event)) {event.preventDefault(); depth++; setOver(true)}}
    const hover = (event: DragEvent) => {if (carries(event)) {event.preventDefault(); event.dataTransfer!.dropEffect = 'copy'}}
    const leave = (event: DragEvent) => {if (carries(event) && --depth <= 0) {depth = 0; setOver(false)}}
    const drop = (event: DragEvent) => {
      if (!carries(event)) return
      event.preventDefault(); depth = 0; setOver(false)
      const transfer = event.dataTransfer!, raw = transfer.getData(entryType)
      let entries: readonly WorkspacePath[] = []
      try {const value = raw ? entry(JSON.parse(raw)) : undefined; entries = value ? [value] : []} catch { /* not an entry */ }
      // An image dragged out of this window is named by its description, such as
      // a file's name, where the browser names it only by its kind.
      const named = source instanceof HTMLImageElement && /\.[a-z0-9]{2,5}$/i.test(source.alt) ? source.alt : undefined
      const files = [...transfer.files].map(file => ({file, filename: named && transfer.files.length === 1 ? named : file.name}))
      const image = files.length || entries.length ? undefined : draggedImage(transfer.getData('text/html'))
      const quote = files.length || entries.length || image ? '' : transfer.getData('text/plain')
      const label = source?.closest('[data-source]')?.getAttribute('data-source') ?? undefined
      latest.current?.({files, entries, images: image ? [image] : [], ...(quote.trim() ? {reply: {quote, ...(label ? {source: label} : {})}} : {})})
      source = undefined
    }
    document.addEventListener('dragstart', start, true)
    document.addEventListener('dragend', end, true)
    element.addEventListener('dragenter', enter)
    element.addEventListener('dragover', hover)
    element.addEventListener('dragleave', leave)
    element.addEventListener('drop', drop)
    return () => {
      element.removeEventListener('dragenter', enter); element.removeEventListener('dragover', hover)
      element.removeEventListener('dragleave', leave); element.removeEventListener('drop', drop)
      document.removeEventListener('dragstart', start, true); document.removeEventListener('dragend', end, true)
      setOver(false)
    }
  }, [enabled])
  // A page shown in the window hands over a drag it may not make into this one
  // itself; it lands where the pointer is released, as a drop would.
  useEffect(() => {
    const relay = window.berry?.onDrag
    if (!enabled || !relay) return
    const element = root.current as unknown as HTMLElement
    let dragged: Readonly<{text?: string; image?: string; source?: string}> | undefined
    const inside = (x: number, y: number) => {const hit = document.elementFromPoint(x, y); return !!hit && element.contains(hit)}
    const stop = relay(drag => {
      if (drag.phase === 'start') dragged = drag.image ? {image: drag.image} : {text: drag.text ?? '', ...(drag.source ? {source: drag.source} : {})}
      if (!dragged) return
      const here = drag.phase !== 'cancel' && inside(drag.x, drag.y)
      if (drag.phase === 'end' || drag.phase === 'cancel') {
        const value = dragged
        dragged = undefined; setOver(false); setCarried(undefined)
        if (here) latest.current?.({files: [], entries: [], images: value.image ? [{address: value.image}] : [],
          ...(value.text?.trim() ? {reply: {quote: value.text, ...(value.source ? {source: value.source} : {})}} : {})})
        return
      }
      setOver(here)
      setCarried(here ? {x: drag.x, y: drag.y, label: dragged.image ? 'Image' : dragged.text!.trim().replace(/\s+/g, ' ').slice(0, 60)} : undefined)
    })
    return () => {stop(); setCarried(undefined)}
  }, [enabled])
  return <View ref={root} {...{dataSet: {fileDrop: ''}}} style={{flex: 1, minWidth: 0, minHeight: 0}}>
    {children}
    {over && <View pointerEvents="none" testID="file-drop" style={{position: 'absolute', top: 8, right: 8, bottom: 8, left: 8, zIndex: 20, borderRadius: 16,
      borderWidth: 2, borderStyle: 'dashed', borderColor: color.accent, backgroundColor: color.surface + 'd9', alignItems: 'center', justifyContent: 'center'}}>
      <Text style={{color: color.accent, fontSize: 14, fontWeight: '600'}}>Drop to add to your message</Text>
    </View>}
    {carried && <View pointerEvents="none" testID="dragged" style={{position: 'fixed' as 'absolute', left: carried.x + 14, top: carried.y + 14, zIndex: 30, maxWidth: 260,
      paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8, backgroundColor: color.surface, borderWidth: 1, borderColor: color.border, boxShadow: `0 4px 14px ${color.shadow}`}}>
      <Text numberOfLines={1} style={{color: color.ink, fontSize: 12}}>{carried.label}</Text>
    </View>}
  </View>
}
