import {useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode} from 'react'
import {ActivityIndicator, Pressable, ScrollView, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {Icon} from '../ui/icon.tsx'
import type {Api} from '../../../shared/api.ts'
import type {Storage} from '../../../shared/storage.ts'
import type {InstalledComponentView} from '../../../../machine/ui/components.ts'
import {readWorkspaceChanges, readWorkspaceFile, readWorkspaceListing, readWorkspaceRange, type WorkspaceFile, type WorkspaceListing} from '../../../../server/observations.ts'
import {Code} from '../platform/code'
import {Media} from '../platform/media'
import {Splitter} from '../platform/splitter'
import {usePaneSize} from './work-area.tsx'
import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'
import {Tabs, type TabItem} from '../ui/tabs.tsx'
import {AreaComment} from '../platform/selection-comment'
import {dragEntry} from '../platform/file-drop'
import type {PickedFile, WorkspacePath} from '../platform/contracts.ts'
import {workspaceBytes} from '../platform/workspace-bytes'
import type {IconName} from '../ui/glyphs.ts'
import {MediaType} from '../../../../utils/media-type.ts'
import {workspaceFile, type Machine} from '../annotation.ts'
import type {Views} from '../views.ts'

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
const icon = (file: WorkspaceFile | undefined): IconName => {
  const type = file && 'raw' in file ? new MediaType(file.mediaType).type : undefined
  return type === 'image' ? 'image' : type === 'video' ? 'video' : type === 'audio' ? 'audio' : 'document'
}

// A caller's tab beside the open files, such as the preview: the same kind of
// tab as a file, which the person cannot close. Its actions show while it is
// selected; its content stays mounted while another tab is shown.
export type PaneView = Readonly<{tab: TabItem; content: ReactNode; actions?: ReactNode}>

// Follows the workspace's own change reports until the signal ends. A
// subscription's first report covers everything, so one that ends, as a lost
// connection ends it, is followed by another and misses nothing. Attempts back
// off to 15 s; only an outage that outlasts 30 s is reported, until a report
// arrives again. The API records each failed observation.
async function follow(api: Api, resource: string, signal: AbortSignal, changed: (changes: readonly string[]) => void | Promise<void>,
  outage: (lasting: boolean) => void = () => {}): Promise<void> {
  let delay = 500, lost: number | undefined
  while (!signal.aborted) {
    try {
      for await (const value of api.observe(resource, signal, true)) {
        delay = 500; lost = undefined; outage(false)
        await changed(readWorkspaceChanges(value).changes)
      }
    } catch { /* followed by another subscription below */ }
    if (signal.aborted) return
    lost ??= Date.now()
    if (Date.now() - lost >= 30000) outage(true)
    await new Promise<void>(resolve => {
      const timer = setTimeout(resolve, delay)
      signal.addEventListener('abort', () => {clearTimeout(timer); resolve()}, {once: true})
    })
    delay = Math.min(delay * 2, 15000)
  }
}

// The bytes of a workspace file of any size, read part by part through the viewer.
const parts = (api: Api, resource: string, path: string) => async (offset: number) =>
  readWorkspaceRange(await api.resource(resource, AbortSignal.timeout(30000), {operation: 'range', path, offset, length: 4194304}))

// Workspace files dropped on a conversation are attached with the contents the
// viewer reads, each naming the file it was read from and when. A folder brings
// the files directly inside it. A file of any size is attached: one the viewer
// shows whole travels as read, a larger one is read by its parts.
export async function workspaceFiles(api: Api, paths: readonly WorkspacePath[], machine: Machine | undefined): Promise<readonly PickedFile[]> {
  const files: PickedFile[] = []
  const add = async (resource: string, path: string) => {
    const file = readWorkspaceFile(await api.resource(resource, AbortSignal.timeout(30000), {operation: 'read', path}))
    if ('refused' in file) throw new Error(`${base(path)} cannot be attached. ${file.refused}`)
    const provenance = machine && [workspaceFile(machine, resource, path, 'mediaType' in file ? file.mediaType : undefined)]
    if ('ranged' in file || 'truncated' in file) {
      const whole = await workspaceBytes(parts(api, resource, path), 'mediaType' in file ? file.mediaType : 'text/plain', AbortSignal.timeout(600000))
      files.push({file: whole.file, filename: base(path), ...provenance && {provenance}, release: whole.release})
      return
    }
    const blob = 'raw' in file ? new Blob([Uint8Array.from(atob(file.raw), character => character.charCodeAt(0))], {type: file.mediaType})
      : new Blob([file.text], {type: 'text/plain'})
    files.push({file: blob, filename: base(path), ...provenance && {provenance}})
  }
  for (const {resource, path, directory} of paths) {
    if (!directory) {await add(resource, path); continue}
    const listing = readWorkspaceListing(await api.resource(resource, AbortSignal.timeout(30000), {operation: 'list', path}))
    for (const entry of listing.entries) if (entry.type === 'file') await add(resource, child(path, entry.name))
  }
  return files
}

// A workspace is offered once it holds something: an empty one has nothing to
// show. It follows the workspace's own change reports, as the pane does.
export function useHeldWorkspace(api: Api, view: InstalledComponentView | undefined): InstalledComponentView | undefined {
  const [held, setHeld] = useState(false)
  useEffect(() => {
    setHeld(false)
    if (!view) return
    const controller = new AbortController()
    void follow(api, view.resource, controller.signal, async () =>
      setHeld(readWorkspaceListing(await api.resource(view.resource, controller.signal, {operation: 'list', path: '.'})).entries.length > 0))
    return () => controller.abort()
  }, [api, view?.resource])
  return held ? view : undefined
}

// The workspace as an editor shows it: folders open in place, files open in
// tabs beside them, and both follow the disk while agents change it. Reading
// is all it does; agents own every change. The pane is the one home of a
// caller's views whether or not there are files yet: files arriving add the
// tree beside them, they never move a running page to another container.
// One selected tab decides the content: a caller's view or a file. The tree is
// its own toggle beside whichever tab is selected. A caller asks for one of its
// views with focus, a new request object each time.
export function WorkspacePane({api, view, storage, presentation, views = [], focus, actions}: {
  api: Api; view: InstalledComponentView | undefined; storage?: Storage | undefined
  // Where the pane's layout is kept: its tree, opened folders and tabs come back as they were left.
  presentation: Views
  views?: readonly PaneView[]; focus?: Readonly<{id: string}> | undefined; actions?: ReactNode
}) {
  const {color, scaled, radius, font, selection} = useStyle()
  const [folders, setFolders] = useState<ReadonlyMap<string, Folder>>(new Map())
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set(['.']))
  const [tabs, setTabs] = useState<readonly Tab[]>([])
  const [selected, setSelected] = useState<string | undefined>(focus?.id)
  useEffect(() => {if (focus) setSelected(focus.id)}, [focus])
  const [files, setFiles] = useState(true)
  const [stopped, setStopped] = useState(false)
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
  // The layout the person left comes back once, before it is saved again; a
  // caller's focus still decides the tab in front.
  const saved = useSyncExternalStore(presentation.subscribe, presentation.snapshot)
  const [restored, setRestored] = useState<string>()
  useEffect(() => {
    if (!view || !saved.ready || restored === view.resource) return
    const layout = saved.workspaces?.[view.resource]
    if (layout) {
      setFiles(layout.files)
      setExpanded(new Set(['.', ...layout.expanded]))
      for (const folder of layout.expanded) list(folder)
      setTabs(layout.tabs.map(path => ({path})))
      for (const path of layout.tabs) read(path)
      if (!focus && layout.selected) setSelected(layout.selected)
    }
    setRestored(view.resource)
  }, [view, saved.ready, restored, list, read])
  useEffect(() => {
    if (!view || restored !== view.resource) return
    void presentation.workspace(view.resource, {files, expanded: [...expanded].filter(path => path !== '.'), tabs: tabs.map(tab => tab.path),
      ...(selected ? {selected} : {})})
  }, [presentation, view, restored, files, expanded, tabs.map(tab => tab.path).join('\n'), selected])
  const latest = useRef({expanded, tabs})
  latest.current = {expanded, tabs}
  // The pane follows the workspace's own change reports, never a timer.
  useEffect(() => {
    const controller = new AbortController()
    setStopped(false)
    if (!view) return
    void follow(api, view.resource, controller.signal, changes => {
      const {expanded, tabs} = latest.current
      const changed = (path: string) => changes.some(change => covers(change, path))
      // A folder inside a closed one is listed again when it is shown again.
      const visible = (folder: string): boolean => folder === '.' || expanded.has(folder) && visible(parent(folder))
      for (const folder of expanded) if (visible(folder) && (changed(folder) || changes.some(change => parent(change) === folder))) list(folder)
      for (const tab of tabs) if (changed(tab.path)) read(tab.path)
    }, lasting => {if (!controller.signal.aborted) setStopped(lasting)})
    return () => controller.abort()
  }, [api, view?.resource, list, read])
  const wide = width >= 560
  const fileTab = (path: string) => 'file:' + path
  const strip: readonly TabItem[] = [...views.map(item => item.tab), ...tabs.map(tab => ({id: fileTab(tab.path), icon: icon(tab.file), description: tab.path, closable: true,
    // Two open files of one name are told apart by their paths.
    title: tabs.some(other => other !== tab && base(other.path) === base(tab.path)) ? tab.path : base(tab.path)}))]
  // A selected tab that went away, or none yet, falls to the first one there is.
  const shown = strip.some(item => item.id === selected) ? selected : strip[0]?.id
  const current = views.find(item => item.tab.id === shown)
  const active = shown?.startsWith('file:') ? shown.slice(5) : undefined
  // Narrow, the tree takes the whole pane until something is selected.
  const tree = !!view && (wide ? files : !shown || browsing === shown)
  const toggle = (path: string) => {
    const next = new Set(expanded)
    if (next.delete(path)) {setExpanded(next); return}
    setExpanded(next.add(path))
    list(path)
  }
  const open = (path: string) => {
    if (!tabs.some(tab => tab.path === path)) {setTabs([...tabs, {path}]); read(path)}
    setSelected(fileTab(path))
  }
  const close = (path: string) => {
    const index = tabs.findIndex(tab => tab.path === path), rest = tabs.filter(tab => tab.path !== path)
    setTabs(rest)
    if (active !== path) return
    const next = rest[Math.min(index, rest.length - 1)]
    setSelected(next && fileTab(next.path))
  }
  const rows: ReactNode[] = []
  const walk = (path: string, depth: number) => {
    const folder = folders.get(path), indent = 8 + depth * 14
    if (!folder) {rows.push(<ActivityIndicator key={path + '/…'} accessibilityLabel="Loading folder" color={color.accent} style={{alignSelf: 'flex-start', marginLeft: indent, padding: scaled(4)}} />); return}
    if ('error' in folder) {rows.push(<Text key={path + '/!'} accessibilityRole="alert" style={{color: color.danger, paddingLeft: indent, paddingVertical: scaled(4)}}>{folder.error}</Text>); return}
    if (!folder.listing.entries.length) rows.push(<Text key={path + '/∅'} style={{color: color.muted, paddingLeft: indent, paddingVertical: scaled(4)}}>Empty folder</Text>)
    // Folders before files, as editors list a project.
    const entries = [...folder.listing.entries].sort((a, b) => Number(b.type === 'directory') - Number(a.type === 'directory'))
    for (const entry of entries) {
      const target = child(path, entry.name), folderEntry = entry.type === 'directory', unfolded = folderEntry && expanded.has(target)
      const chosen = !folderEntry && active === target
      // A file or folder can be dragged into a conversation to attach it.
      rows.push(<Pressable key={target} ref={view && (folderEntry || entry.type === 'file') ? dragEntry({resource: view.resource, path: target, directory: folderEntry}) : undefined}
        accessibilityRole="button" accessibilityLabel={entry.name}
        accessibilityState={folderEntry ? {expanded: unfolded} : {selected: chosen}} disabled={!folderEntry && entry.type !== 'file'}
        onPress={() => folderEntry ? toggle(target) : open(target)}
        style={({pressed}) => ({flexDirection: 'row', alignItems: 'center', gap: scaled(6), minHeight: scaled(30), paddingLeft: indent, paddingRight: scaled(8),
          borderRadius: radius(6), backgroundColor: chosen && selection === 'fill' ? color.accentSoft : pressed ? color.fill : 'transparent'})}>
        <Icon name={folderEntry ? unfolded ? 'chevron-down' : 'chevron-right' : 'document'} size={14} color={color.secondary} />
        <Text numberOfLines={1} style={{flex: 1, color: chosen ? selection === 'ink' ? color.ink : color.accent : entry.type === 'file' || folderEntry ? color.ink : color.muted,
          fontSize: scaled(13), fontWeight: chosen && selection === 'ink' ? font.weight.bold : font.weight.normal}}>{entry.name}</Text>
      </Pressable>)
      if (unfolded) walk(target, depth + 1)
    }
    if (folder.listing.truncated) rows.push(<Text key={path + '/+'} style={{color: color.muted, paddingLeft: indent, paddingVertical: scaled(4)}}>Only the first entries are shown</Text>)
  }
  walk('.', 0)
  const opened = tabs.find(tab => tab.path === active), file = opened?.file
  // Images, audio and video play in the same viewer as attachments. The player
  // is rebuilt only for new bytes, not while the pane is being resized.
  const media = useMemo(() => file && 'raw' in file
    ? <Media key={file.path} part={{mediaType: file.mediaType, raw: file.raw, filename: base(file.path)}} />
    : file && 'ranged' in file && view ? <PartsMedia key={file.path} api={api} resource={view.resource} file={file} /> : undefined, [file, api, view])
  const content = !opened ? <View style={{flex: 1, alignItems: 'center', justifyContent: 'center', padding: scaled(24)}}>
    <Text style={{color: color.muted}}>Select a file to read it.</Text>
  </View> : file && 'text' in file ? <View style={{flex: 1, minHeight: 0}}>
      {file.truncated && <Text accessibilityRole="text" style={{color: color.muted, paddingHorizontal: scaled(12), paddingVertical: scaled(6)}}>
        {`Showing the beginning of this ${amount(file.bytes)} file. The whole file stays in the workspace and attaches whole.`}</Text>}
      <Code key={opened.path} text={file.text} language={language(opened.path)} title={opened.path} fill />
    </View>
    // A file's path names the source of a picture dragged or framed from it, as the code view's does.
    : media ? <View {...{dataSet: {source: opened.path}}} style={{flex: 1, minHeight: 0, padding: scaled(12), alignItems: 'center', justifyContent: 'center'}}>
      <View style={{width: '100%', height: '100%', minHeight: 0, alignItems: 'center', justifyContent: 'center'}}>{media}</View>
    </View> : <View style={{padding: scaled(16), gap: scaled(8)}}>
      <Text selectable style={{color: color.ink, fontWeight: font.weight.semibold}}>{opened.path}</Text>
      {file || opened.error ? <Text selectable accessibilityRole="alert" style={{color: color.secondary}}>
        {file && 'refused' in file ? `This file cannot be shown. ${file.refused}` : opened.error}</Text>
        : <ActivityIndicator accessibilityLabel="Opening file" color={color.accent} style={{alignSelf: 'flex-start'}} />}
    </View>
  const maximum = Math.max(160, width - 8 - 240), size = Math.max(160, Math.min(maximum, paneSize.size ?? 240))
  // The workspace names its resource: a file marked or captured in its views is named on it.
  return <View {...{dataSet: {workspace: view?.resource}}} style={{flex: 1, minHeight: 0}} onLayout={event => {
    const next = event.nativeEvent.layout.width
    if (next > 0) setWidth(next)
  }}>
    <AreaComment>{area => <Tabs label="Open tabs" tabs={strip} selected={shown} select={setSelected} close={id => close(id.slice(5))}
      leading={view && <Button label="Files" icon={tree ? 'folder-open' : 'folder'} compact selected={tree}
        onPress={() => wide ? setFiles(value => !value) : setBrowsing(tree ? undefined : shown)} />}
      trailing={<>{area.tool}{current?.actions}{actions}</>} overlay={area.overlay}>
      {stopped && <Text accessibilityLiveRegion="polite"
        style={{color: color.muted, fontSize: scaled(12), paddingHorizontal: scaled(12), paddingVertical: scaled(4), borderBottomWidth: 1, borderColor: color.border}}>Reconnecting to the workspace…</Text>}
      <View style={{flex: 1, minHeight: 0, flexDirection: 'row'}}>
        {tree && <View nativeID={treeId} style={wide ? {width: size, minHeight: 0} : {flex: 1, minHeight: 0}}>
          <ScrollView accessibilityLabel="Workspace files" style={{flex: 1}} contentContainerStyle={{padding: scaled(4), paddingBottom: scaled(12)}}>{rows}</ScrollView>
        </View>}
        {tree && wide && <Splitter value={size} min={160} max={maximum} onChange={paneSize.setSize} onDrag={paneSize.setResizing}
          label="Resize files" controls={treeId} pane="before" />}
        {/* Views stay mounted while hidden: a running page survives looking at files. */}
        <View style={{flex: 1, minWidth: 0, minHeight: 0, display: wide || !tree ? 'flex' : 'none'}}>
          {views.map(item => <View key={item.tab.id} style={{flex: 1, minHeight: 0, display: item === current ? 'flex' : 'none'}}>{item.content}</View>)}
          {!current && content}
        </View>
      </View>
    </Tabs>}</AreaComment>
  </View>
}

const amount = (bytes: number) => bytes < 1048576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1).replace(/\.0$/, '')} MB`

// Media too large for one answer plays from its parts, joined while it is shown.
function PartsMedia({api, resource, file}: {api: Api; resource: string; file: Extract<WorkspaceFile, {ranged: true}>}) {
  const {color} = useStyle()
  const [source, setSource] = useState<{url: string} | {error: string}>()
  useEffect(() => {
    const controller = new AbortController()
    let release: (() => void) | undefined
    void workspaceBytes(parts(api, resource, file.path), file.mediaType, controller.signal).then(whole => {
      if (controller.signal.aborted) {whole.release(); return}
      release = whole.release
      setSource({url: whole.url})
    }, error => {if (!controller.signal.aborted) setSource({error: message(error)})})
    return () => {controller.abort(); release?.()}
  }, [api, resource, file])
  if (!source) return <ActivityIndicator accessibilityLabel="Opening file" color={color.accent} />
  if ('error' in source) return <Text accessibilityRole="alert" style={{color: color.secondary}}>{source.error}</Text>
  return <Media part={{mediaType: file.mediaType, url: source.url, filename: base(file.path)}} />
}
