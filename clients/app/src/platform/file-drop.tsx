import {useEffect, useRef, useState} from 'react'
import {Text, View} from 'react-native'
import type {FileDropProps, WorkspacePath} from './contracts.ts'
import {useTheme} from '../ui/theme.tsx'

// The one format a workspace entry carries while it is dragged.
const entryType = 'application/x-berry-workspace-entry'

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

/** The one drop target of a conversation: files from the system and entries
 * from a workspace's files, shown as a drop zone while they are dragged over. */
export function FileDrop({onDrop, children}: FileDropProps) {
  const {color} = useTheme(), root = useRef<View>(null), [over, setOver] = useState(false)
  const latest = useRef(onDrop)
  latest.current = onDrop
  const enabled = !!onDrop
  useEffect(() => {
    if (!enabled) return
    const element = root.current as unknown as HTMLElement
    // Entering and leaving nested elements pair up; the zone shows while any is entered.
    let depth = 0
    const carries = (event: DragEvent) => [...event.dataTransfer?.types ?? []].some(type => type === 'Files' || type === entryType)
    const enter = (event: DragEvent) => {if (carries(event)) {event.preventDefault(); depth++; setOver(true)}}
    const hover = (event: DragEvent) => {if (carries(event)) {event.preventDefault(); event.dataTransfer!.dropEffect = 'copy'}}
    const leave = (event: DragEvent) => {if (carries(event) && --depth <= 0) {depth = 0; setOver(false)}}
    const drop = (event: DragEvent) => {
      if (!carries(event)) return
      event.preventDefault(); depth = 0; setOver(false)
      const transfer = event.dataTransfer!, raw = transfer.getData(entryType)
      let entries: readonly WorkspacePath[] = []
      try {const value = raw ? entry(JSON.parse(raw)) : undefined; entries = value ? [value] : []} catch { /* not an entry */ }
      latest.current?.({files: [...transfer.files].map(file => ({file, filename: file.name})), entries})
    }
    element.addEventListener('dragenter', enter)
    element.addEventListener('dragover', hover)
    element.addEventListener('dragleave', leave)
    element.addEventListener('drop', drop)
    return () => {
      element.removeEventListener('dragenter', enter); element.removeEventListener('dragover', hover)
      element.removeEventListener('dragleave', leave); element.removeEventListener('drop', drop)
      setOver(false)
    }
  }, [enabled])
  return <View ref={root} {...{dataSet: {fileDrop: ''}}} style={{flex: 1, minWidth: 0, minHeight: 0}}>
    {children}
    {over && <View pointerEvents="none" testID="file-drop" style={{position: 'absolute', top: 8, right: 8, bottom: 8, left: 8, zIndex: 20, borderRadius: 16,
      borderWidth: 2, borderStyle: 'dashed', borderColor: color.accent, backgroundColor: color.surface + 'd9', alignItems: 'center', justifyContent: 'center'}}>
      <Text style={{color: color.accent, fontSize: 14, fontWeight: '600'}}>Drop to attach to your message</Text>
    </View>}
  </View>
}
