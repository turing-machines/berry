import {useCallback, useEffect, useRef, useState, type ReactNode} from 'react'
import {ActivityIndicator, Pressable, ScrollView, Text, View} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import type {Api} from '../../../shared/api.ts'
import type {InstalledComponentView} from '../../../../machine/ui/components.ts'
import {readWorkspaceFile, readWorkspaceListing, type WorkspaceFile, type WorkspaceListing} from '../../../../server/observations.ts'
import {Code} from '../platform/code'
import {useTheme} from '../ui/theme.tsx'
import {Button} from '../ui/button.tsx'

type Folder = {listing: WorkspaceListing} | {error: string}
type Opened = {path: string; file?: WorkspaceFile; error?: string}

const child = (parent: string, name: string) => parent === '.' ? name : `${parent}/${name}`
const message = (error: unknown) => error instanceof Error ? error.message : 'The workspace could not be read'
// The highlighter names languages by their usual file extensions; a file
// without one, such as Makefile, is named by itself.
const language = (path: string) => {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  return name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name
}

// The workspace as an editor shows it: folders open in place, a file opens
// beside them. Reading is all it does; agents own every change.
export function WorkspacePane({api, view}: {api: Api; view: InstalledComponentView}) {
  const {color} = useTheme()
  const [folders, setFolders] = useState<ReadonlyMap<string, Folder>>(new Map())
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set(['.']))
  const [opened, setOpened] = useState<Opened>()
  const [width, setWidth] = useState(0)
  // Answers that arrive after the pane closed are dropped, never applied.
  const lifetime = useRef<AbortController>(undefined)
  useEffect(() => {
    const controller = lifetime.current = new AbortController()
    return () => controller.abort()
  }, [api, view.resource])
  const closed = () => !!lifetime.current?.signal.aborted
  const send = useCallback((command: {operation: 'list' | 'read'; path: string}) =>
    api.resource(view.resource, AbortSignal.timeout(15000), command), [api, view.resource])
  const list = useCallback(async (path: string) => {
    let folder: Folder
    try {folder = {listing: readWorkspaceListing(await send({operation: 'list', path}))}}
    catch (error) {folder = {error: message(error)}}
    if (!closed()) setFolders(current => new Map(current).set(path, folder))
  }, [send])
  const read = useCallback(async (path: string) => {
    setOpened(current => current?.path === path ? current : {path})
    let result: Opened
    try {result = {path, file: readWorkspaceFile(await send({operation: 'read', path}))}}
    catch (error) {result = {path, error: message(error)}}
    if (!closed()) setOpened(current => current?.path === path ? result : current)
  }, [send])
  useEffect(() => {void list('.')}, [list])
  // Agents keep writing while the person reads: refreshing re-reads what is open.
  const refresh = () => {
    for (const path of expanded) void list(path)
    if (opened) void read(opened.path)
  }
  const toggle = (path: string) => {
    const next = new Set(expanded)
    if (next.delete(path)) {setExpanded(next); return}
    setExpanded(next.add(path))
    void list(path)
  }
  const rows: ReactNode[] = []
  const walk = (path: string, depth: number) => {
    const folder = folders.get(path), indent = 8 + depth * 14
    if (!folder) {rows.push(<ActivityIndicator key={path + '/…'} accessibilityLabel="Loading folder" color={color.accent} style={{alignSelf: 'flex-start', marginLeft: indent, padding: 4}} />); return}
    if ('error' in folder) {rows.push(<Text key={path + '/!'} accessibilityRole="alert" style={{color: color.danger, paddingLeft: indent, paddingVertical: 4}}>{folder.error}</Text>); return}
    if (!folder.listing.entries.length) rows.push(<Text key={path + '/∅'} style={{color: color.muted, paddingLeft: indent, paddingVertical: 4}}>Empty folder</Text>)
    // Folders before files, as editors list a project.
    const entries = [...folder.listing.entries].sort((a, b) => Number(b.type === 'directory') - Number(a.type === 'directory'))
    for (const entry of entries) {
      const target = child(path, entry.name), folderEntry = entry.type === 'directory', open = folderEntry && expanded.has(target)
      const selected = !folderEntry && opened?.path === target
      rows.push(<Pressable key={target} accessibilityRole="button" accessibilityLabel={entry.name}
        accessibilityState={folderEntry ? {expanded: open} : {selected}} disabled={!folderEntry && entry.type !== 'file'}
        onPress={() => folderEntry ? toggle(target) : void read(target)}
        style={({pressed}) => ({flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 30, paddingLeft: indent, paddingRight: 8,
          borderRadius: 6, backgroundColor: selected ? color.accentSoft : pressed ? color.fill : 'transparent'})}>
        <Ionicons name={folderEntry ? open ? 'chevron-down' : 'chevron-forward' : 'document-text-outline'} size={14} color={color.secondary} />
        <Text numberOfLines={1} style={{flex: 1, color: selected ? color.accent : entry.type === 'file' || folderEntry ? color.ink : color.muted, fontSize: 13}}>{entry.name}</Text>
      </Pressable>)
      if (open) walk(target, depth + 1)
    }
    if (folder.listing.truncated) rows.push(<Text key={path + '/+'} style={{color: color.muted, paddingLeft: indent, paddingVertical: 4}}>Only the first entries are shown</Text>)
  }
  walk('.', 0)
  const wide = width >= 560
  const tree = <View style={{flex: wide ? undefined : 1, width: wide ? Math.min(300, Math.max(180, width * 0.32)) : undefined, minHeight: 0,
    borderRightWidth: wide ? 1 : 0, borderColor: color.border}}>
    <View style={{flexDirection: 'row', alignItems: 'center', paddingLeft: 12, minHeight: 40}}>
      <Text accessibilityRole="header" style={{flex: 1, color: color.secondary, fontSize: 12, fontWeight: '600'}}>Files</Text>
      <Button label="Refresh files" icon="refresh-outline" compact onPress={refresh} />
    </View>
    <ScrollView accessibilityLabel="Workspace files" style={{flex: 1}} contentContainerStyle={{paddingHorizontal: 4, paddingBottom: 12}}>{rows}</ScrollView>
  </View>
  const file = opened && <View style={{flex: 1, minWidth: 0, minHeight: 0}}>
    {!wide && <View style={{flexDirection: 'row', alignItems: 'center'}}>
      <Button label="Files" icon="arrow-back" onPress={() => setOpened(undefined)} />
    </View>}
    {opened.file && 'text' in opened.file ? <Code key={opened.path} text={opened.file.text} language={language(opened.path)} title={opened.path} fill />
      : <View style={{padding: 16, gap: 8}}>
        <Text selectable style={{color: color.ink, fontWeight: '600'}}>{opened.path}</Text>
        {opened.file || opened.error ? <Text selectable accessibilityRole="alert" style={{color: color.secondary}}>
          {opened.file && 'refused' in opened.file ? `This file is not shown as text. ${opened.file.refused}` : opened.error}</Text>
          : <ActivityIndicator accessibilityLabel="Opening file" color={color.accent} style={{alignSelf: 'flex-start'}} />}
      </View>}
  </View>
  return <View style={{flex: 1, minHeight: 0, flexDirection: wide ? 'row' : 'column'}} onLayout={event => {
    const next = event.nativeEvent.layout.width
    if (next > 0) setWidth(next)
  }}>
    {(wide || !opened) && tree}
    {wide ? file ?? <View style={{flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24}}>
      <Text style={{color: color.muted}}>Select a file to read it.</Text>
    </View> : file}
  </View>
}
