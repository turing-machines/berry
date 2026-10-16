import {useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode} from 'react'
import {ActivityIndicator, Pressable, ScrollView, Text, View} from 'react-native'
import {Ionicons} from '@expo/vector-icons'
import type {Api} from '../../../shared/api.ts'
import type {Storage} from '../../../shared/storage.ts'
import type {InstalledComponentView} from '../../../../machine/ui/components.ts'
import {readWorkspaceChanges, readWorkspaceFile, readWorkspaceListing, type WorkspaceFile, type WorkspaceListing} from '../../../../server/observations.ts'
import {Code} from '../platform/code'
import {Media} from '../platform/media'
import {Splitter} from '../platform/splitter'
import {usePaneSize} from './work-area.tsx'
import {useTheme} from '../ui/theme.tsx'
import {Button} from '../ui/button.tsx'
import {Tabs, type TabItem} from '../ui/tabs.tsx'
import type {IconName} from '../ui/contracts.ts'
import {MediaType} from '../../../../utils/media-type.ts'

type Folder = {listing: WorkspaceListing} | {error: string}
type Tab = {path: string; file?: WorkspaceFile; error?: string}

const child = (parent: string, name: string) => parent === '.' ? name : `${parent}/${name}`
const parent = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.'
const base = (path: string) => path.slice(path.lastIndexOf('/') + 1)
// A change to a path covers everything beneath it; "." is the whole workspace.
const covers = (change: string, path: string) => change === '.' || path === change || path.startsWith(change + '/')
const message = (error: unknown) => error instanceof Error ? error.message : 'The workspace could not be read'
// The highlighter names languages by their usual file extensions; a file
// without one, such as Makefile, is named by itself.
const language = (path: string) => {
  const name = base(path).toLowerCase()
  return name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : name
}

// A caller's view shown as a tab beside the open files, such as the preview.
export type PaneView = Readonly<{tab: TabItem; content: ReactNode}>

// A workspace is offered once it holds something: an empty one has nothing to
// show. It follows the workspace's own change reports, as the pane does.
export function useHeldWorkspace(api: Api, view: InstalledComponentView | undefined): InstalledComponentView | undefined {
  const [held, setHeld] = useState(false)
  useEffect(() => {
    setHeld(false)
    if (!view) return
    const controller = new AbortController()
    void (async () => {
      for await (const _change of api.observe(view.resource, controller.signal, true))
        setHeld(readWorkspaceListing(await api.resource(view.resource, controller.signal, {operation: 'list', path: '.'})).entries.length > 0)
    })().catch(() => {})
    return () => controller.abort()
  }, [api, view?.resource])
  return held ? view : undefined
}

// The workspace as an editor shows it: folders open in place, files open in
// tabs beside them, and both follow the disk while agents change it. Reading
// is all it does; agents own every change. The pane is the one home of a
// caller's views whether or not there are files yet: files arriving add the
// tree beside them, they never move a running page to another container.
export function WorkspacePane({api, view, storage, views = [], shown, show, actions}: {
  api: Api; view: InstalledComponentView | undefined; storage?: Storage | undefined
  views?: readonly PaneView[]; shown?: string | undefined; show?: ((id: string | undefined) => void) | undefined; actions?: ReactNode
}) {
  const {color} = useTheme()
  const [folders, setFolders] = useState<ReadonlyMap<string, Folder>>(new Map())
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set(['.']))
  const [tabs, setTabs] = useState<readonly Tab[]>([])
  const [active, setActive] = useState<string>()
  const [files, setFiles] = useState(true)
  const [stopped, setStopped] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [width, setWidth] = useState(0)
  const paneSize = usePaneSize(storage, 'workspace-files-width', 160), treeId = useId()
  const [browsing, setBrowsing] = useState<string>()
  // Answers that arrive after the pane closed are dropped, never applied.
  // One read per folder or file is in flight at a time; changes reported
  // meanwhile are answered by one more read once it ends.
  const lifetime = useRef<{signal: AbortSignal; reading: Map<string, boolean>}>(undefined)
  useEffect(() => {
    const controller = new AbortController()
    lifetime.current = {signal: controller.signal, reading: new Map()}
    return () => controller.abort()
  }, [api, view?.resource])
  const once = useCallback(function once(key: string, run: (signal: AbortSignal) => Promise<void>) {
    const current = lifetime.current
    if (!current || current.signal.aborted) return
    if (current.reading.has(key)) {current.reading.set(key, true); return}
    current.reading.set(key, false)
    void run(current.signal).finally(() => {
      const again = current.reading.get(key)
      current.reading.delete(key)
      if (again && !current.signal.aborted) once(key, run)
    })
  }, [])
  const send = useCallback((command: {operation: 'list' | 'read'; path: string}) =>
    api.resource(view!.resource, AbortSignal.timeout(30000), command), [api, view?.resource])
  const list = useCallback((path: string) => once('list:' + path, async signal => {
    let folder: Folder
    try {folder = {listing: readWorkspaceListing(await send({operation: 'list', path}))}}
    catch (error) {folder = {error: message(error)}}
    if (!signal.aborted) setFolders(current => new Map(current).set(path, folder))
  }), [once, send])
  const read = useCallback((path: string) => once('read:' + path, async signal => {
    let tab: Tab
    try {tab = {path, file: readWorkspaceFile(await send({operation: 'read', path}))}}
    catch (error) {tab = {path, error: message(error)}}
    if (!signal.aborted) setTabs(current => current.map(item => item.path === path ? tab : item))
  }), [once, send])
  useEffect(() => {if (view) list('.')}, [list, view])
  const latest = useRef({expanded, tabs})
  latest.current = {expanded, tabs}
  // The pane follows the workspace's own change reports, never a timer. The
  // first report covers everything, so a reconnected pane misses nothing.
  useEffect(() => {
    const controller = new AbortController()
    setStopped('')
    if (!view) return
    void (async () => {
      for await (const value of api.observe(view.resource, controller.signal, true)) {
        const {changes} = readWorkspaceChanges(value), {expanded, tabs} = latest.current
        const changed = (path: string) => changes.some(change => covers(change, path))
        // A folder inside a closed one is listed again when it is shown again.
        const visible = (folder: string): boolean => folder === '.' || expanded.has(folder) && visible(parent(folder))
        for (const folder of expanded) if (visible(folder) && (changed(folder) || changes.some(change => parent(change) === folder))) list(folder)
        for (const tab of tabs) if (changed(tab.path)) read(tab.path)
      }
      throw new Error('The workspace stopped reporting changes')
    })().catch(error => {if (!controller.signal.aborted) setStopped(message(error))})
    return () => controller.abort()
  }, [api, view?.resource, attempt, list, read])
  const wide = width >= 560
  // A caller's view, such as the conversation's preview, is shown instead of
  // the files while selected; selecting a file returns to the files.
  const current = views.find(item => item.tab.id === shown)
  // Narrow, the tree takes the whole pane until something is selected.
  const selection = current ? 'view:' + current.tab.id : active ?? ''
  const tree = !!view && (wide ? files && !current : !selection || browsing === selection)
  const toggle = (path: string) => {
    const next = new Set(expanded)
    if (next.delete(path)) {setExpanded(next); return}
    setExpanded(next.add(path))
    list(path)
  }
  const open = (path: string) => {
    if (!tabs.some(tab => tab.path === path)) {setTabs([...tabs, {path}]); read(path)}
    setActive(path)
    show?.(undefined)
  }
  const close = (path: string) => {
    const index = tabs.findIndex(tab => tab.path === path), rest = tabs.filter(tab => tab.path !== path)
    setTabs(rest)
    if (active !== path) return
    setActive(rest[Math.min(index, rest.length - 1)]?.path)
    if (!rest.length && !current && views.length) show?.(views[0]!.tab.id)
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
      const target = child(path, entry.name), folderEntry = entry.type === 'directory', unfolded = folderEntry && expanded.has(target)
      const selected = !folderEntry && !current && active === target
      rows.push(<Pressable key={target} accessibilityRole="button" accessibilityLabel={entry.name}
        accessibilityState={folderEntry ? {expanded: unfolded} : {selected}} disabled={!folderEntry && entry.type !== 'file'}
        onPress={() => folderEntry ? toggle(target) : open(target)}
        style={({pressed}) => ({flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 30, paddingLeft: indent, paddingRight: 8,
          borderRadius: 6, backgroundColor: selected ? color.accentSoft : pressed ? color.fill : 'transparent'})}>
        <Ionicons name={folderEntry ? unfolded ? 'chevron-down' : 'chevron-forward' : 'document-text-outline'} size={14} color={color.secondary} />
        <Text numberOfLines={1} style={{flex: 1, color: selected ? color.accent : entry.type === 'file' || folderEntry ? color.ink : color.muted, fontSize: 13}}>{entry.name}</Text>
      </Pressable>)
      if (unfolded) walk(target, depth + 1)
    }
    if (folder.listing.truncated) rows.push(<Text key={path + '/+'} style={{color: color.muted, paddingLeft: indent, paddingVertical: 4}}>Only the first entries are shown</Text>)
  }
  walk('.', 0)
  const opened = tabs.find(tab => tab.path === active), file = opened?.file
  // Images, audio and video play in the same viewer as attachments. The player
  // is rebuilt only for new bytes, not while the pane is being resized.
  const media = useMemo(() => file && 'raw' in file
    ? <Media key={file.path} part={{mediaType: file.mediaType, raw: file.raw, filename: base(file.path)}} /> : undefined, [file])
  const content = !opened ? <View style={{flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24}}>
    <Text style={{color: color.muted}}>Select a file to read it.</Text>
  </View> : file && 'text' in file ? <Code key={opened.path} text={file.text} language={language(opened.path)} title={opened.path} fill />
    : media ? <View style={{flex: 1, minHeight: 0, padding: 12, alignItems: 'center', justifyContent: 'center'}}>
      <View style={{width: '100%', height: '100%', minHeight: 0, alignItems: 'center', justifyContent: 'center'}}>{media}</View>
    </View> : <View style={{padding: 16, gap: 8}}>
      <Text selectable style={{color: color.ink, fontWeight: '600'}}>{opened.path}</Text>
      {file || opened.error ? <Text selectable accessibilityRole="alert" style={{color: color.secondary}}>
        {file && 'refused' in file ? `This file cannot be shown. ${file.refused}` : opened.error}</Text>
        : <ActivityIndicator accessibilityLabel="Opening file" color={color.accent} style={{alignSelf: 'flex-start'}} />}
    </View>
  const icon = (file: WorkspaceFile | undefined): IconName => {
    const type = file && 'raw' in file ? new MediaType(file.mediaType).type : undefined
    return type === 'image' ? 'image-outline' : type === 'video' ? 'videocam-outline' : type === 'audio' ? 'musical-note-outline' : 'document-text-outline'
  }
  const strip: readonly TabItem[] = [...views.map(item => item.tab), ...tabs.map(tab => ({id: 'file:' + tab.path, icon: icon(tab.file), description: tab.path, closable: true,
    // Two open files of one name are told apart by their paths.
    title: tabs.some(other => other !== tab && base(other.path) === base(tab.path)) ? tab.path : base(tab.path)}))]
  const maximum = Math.max(160, width - 8 - 240), size = Math.max(160, Math.min(maximum, paneSize.size ?? 240))
  return <View style={{flex: 1, minHeight: 0}} onLayout={event => {
    const next = event.nativeEvent.layout.width
    if (next > 0) setWidth(next)
  }}>
    <Tabs label="Open tabs" tabs={strip} selected={current ? current.tab.id : active === undefined ? undefined : 'file:' + active}
      select={id => {if (id.startsWith('file:')) {setActive(id.slice(5)); show?.(undefined)} else show?.(id)}} close={id => close(id.slice(5))}
      leading={view && <Button label="Files" icon={tree ? 'folder-open-outline' : 'folder-outline'} compact selected={tree}
        onPress={() => !wide ? setBrowsing(tree ? undefined : selection) : current ? (setFiles(true), show?.(undefined)) : setFiles(value => !value)} />} trailing={actions}>
      {!!stopped && <View style={{flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 12, borderBottomWidth: 1, borderColor: color.border}}>
        <Text accessibilityRole="alert" style={{flex: 1, color: color.secondary, fontSize: 12}}>Files no longer follow the workspace. {stopped}</Text>
        <Button label="Reconnect" onPress={() => setAttempt(value => value + 1)} />
      </View>}
      <View style={{flex: 1, minHeight: 0, flexDirection: 'row'}}>
        {tree && <View nativeID={treeId} style={wide ? {width: size, minHeight: 0} : {flex: 1, minHeight: 0}}>
          <ScrollView accessibilityLabel="Workspace files" style={{flex: 1}} contentContainerStyle={{padding: 4, paddingBottom: 12}}>{rows}</ScrollView>
        </View>}
        {tree && wide && <Splitter value={size} min={160} max={maximum} onChange={paneSize.setSize} onDrag={paneSize.setResizing}
          label="Resize files" controls={treeId} pane="before" />}
        {/* Views stay mounted while hidden: a running page survives looking at files. */}
        <View style={{flex: 1, minWidth: 0, minHeight: 0, display: wide || !tree ? 'flex' : 'none'}}>
          {views.map(item => <View key={item.tab.id} style={{flex: 1, minHeight: 0, display: item === current ? 'flex' : 'none'}}>{item.content}</View>)}
          {!current && content}
        </View>
      </View>
    </Tabs>
  </View>
}
