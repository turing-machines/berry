import { createContext, useContext, useMemo, memo, useEffect, useState, type ReactNode } from 'react'
import {ActivityIndicator, Image, Pressable, ScrollView, Text, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { MediaType } from '../../../../utils/media-type.ts'
import type { Part } from '../../../../machine/ports/content.ts'
import type {Environment, MediaSource} from '../platform/contracts.ts'
import type {Api} from '../../../shared/api.ts'
import { Media } from '../platform/media'
import {Modal, useDismiss} from '../platform/modal'
import { useTheme } from '../ui/theme.tsx'
import { Button } from '../ui/button.tsx'
import {logError} from '../../../../utils/log.ts'
import {attachmentInfo} from '../attachment.ts'
import {ReferenceChip} from '../ui/reference-chip.tsx'

export type MediaPart = Exclude<Part, { text: string }>
export const mediaUri = (part: MediaSource['part']): string => 'raw' in part ? new MediaType(part.mediaType).dataURL(part.raw) : part.url
const name = (part: MediaPart) => attachmentInfo(part).name
const visual = (part: MediaPart) => ['image', 'video'].includes(new MediaType(part.mediaType).type)
const bytes = (part: MediaPart) => attachmentInfo(part).details

const AttachmentContext=createContext<{api:Api;environment:Environment}|undefined>(undefined)
export function AttachmentsProvider({api,environment,children}:{api:Api|undefined;environment:Environment;children:ReactNode}){
  const value=useMemo(()=>api?{api,environment}:undefined,[api,environment])
  return <AttachmentContext.Provider value={value}>{children}</AttachmentContext.Provider>
}

// MIME type chooses the presentation. Retained bytes use the same authenticated
// resolver in composer, message gallery and viewer, regardless of the sender.
function AttachmentMedia({part,thumbnail=false,onAspect}:{part:MediaPart;thumbnail?:boolean;onAspect?:(aspect:number)=>void}){
  const context=useContext(AttachmentContext),{color}=useTheme()
  const key='file' in part?JSON.stringify(part):''
  const [resolved,setResolved]=useState<{key:string;source:MediaSource}>(),[error,setError]=useState('')
  useEffect(()=>{
    setError('')
    if(!('file' in part))return
    const controller=new AbortController()
    let source:MediaSource|undefined
    if(!context){setError('Attachment connection is unavailable');return}
    const log=context.api.log.scope('ui').with({valueId:part.file.$ref,bytes:part.bytes,operation:'attachment',phase:'resolve',mode:thumbnail?'thumbnail':'viewer'})
    const started=log.time()
    void context.environment.media(part,context.api,AbortSignal.any([controller.signal,AbortSignal.timeout(300000)])).then(value=>{
      source=value
      if(controller.signal.aborted)value.release()
      else {setResolved({key,source:value});log.emit('info','ui.attachment',{outcome:'completed',durationMs:log.elapsed(started)})}
    }).catch(error=>{if(!controller.signal.aborted){setError(error instanceof Error?error.message:'Preview could not be loaded');log.emit('warn','ui.attachment',{outcome:'failed',durationMs:log.elapsed(started),...logError(error)})}})
    return()=>{controller.abort();source?.release()}
  },[context,key])
  const shown='file' in part?resolved?.key===key?resolved.source.part:undefined:part
  const uri=shown?mediaUri(shown):undefined
  useEffect(()=>{
    if(!uri || !onAspect || new MediaType(part.mediaType).type!=='image')return
    let live=true
    Image.getSize(uri,(width,height)=>{if(live && width && height)onAspect(width/height)},()=>{})
    return()=>{live=false}
  },[uri,part.mediaType,onAspect])
  if(error)return <Text accessibilityRole="alert" style={{color:color.danger}}>{error}</Text>
  if(!shown)return <ActivityIndicator accessibilityLabel="Loading attachment" color={color.secondary}/>
  return <Media part={shown} thumbnail={thumbnail}/>
}

function FileIcon({part, compact = false}: {part: MediaPart; compact?: boolean}) {
  const {color} = useTheme(), info = attachmentInfo(part)
  return <View style={{width: compact ? 34 : 44, height: compact ? 38 : 50, borderRadius: 9,
    backgroundColor: color.accentSoft, alignItems: 'center', justifyContent: 'center', gap: 2}}>
    <Ionicons name={info.icon} size={compact ? 19 : 24} color={color.accent} />
    {!compact && <Text numberOfLines={1} style={{fontSize: 8, fontWeight: '700', color: color.accent, maxWidth: 40}}>{info.type}</Text>}
  </View>
}

function Thumbnail({ part, onAspect }: { part: MediaPart; onAspect?: (aspect: number) => void }) {
  return <AttachmentMedia part={part} thumbnail {...(onAspect?{onAspect}:{})}/>
}

export const ComposerStrip = memo(function ComposerStrip({ parts, onRemove }: { parts: readonly Part[]; onRemove(index: number): void }) {
  const { color } = useTheme()
  if (!parts.length) return null
  return <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, padding: 2 }}>
    {parts.map((part, index) => 'text' in part ? null : <View key={index} style={visual(part)
      ? { width: 54, height: 54, borderRadius: 11, overflow: 'hidden', backgroundColor: color.fill }
      : { width: 260, height: 60, flexDirection: 'row', alignItems: 'center', gap: 9, borderRadius: 11, borderWidth: 1, borderColor: color.border, backgroundColor: color.fill, paddingLeft: 10 }}>
      {visual(part) ? <Thumbnail part={part} /> : <><FileIcon part={part} compact /><View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} ellipsizeMode="middle" style={{ color: color.ink, fontSize: 12, fontWeight: '600' }}>{name(part)}</Text><Text numberOfLines={1} style={{ color: color.secondary, fontSize: 11, marginTop: 3 }}>{bytes(part)}</Text></View></>}
      <Pressable accessibilityRole="button" accessibilityLabel={`Remove ${name(part)}`} onPress={() => onRemove(index)} hitSlop={7}
        style={visual(part) ? { position: 'absolute', top: 3, right: 3, width: 22, height: 22, borderRadius: 11, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center' } : { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
        <Ionicons name="close" size={14} color={visual(part) ? '#fff' : color.muted} />
      </Pressable>
    </View>)}
  </ScrollView>
})

export function Gallery({ parts, onOpen }: { parts: readonly MediaPart[]; onOpen(index: number): void }) {
  const { color } = useTheme()
  const [available, setAvailable] = useState(360)
  const [aspect, setAspect] = useState(4 / 3)
  const pictures = parts.map((part, index) => ({ part, index })).filter(({ part }) => visual(part))
  const width = Math.min(available, 360)
  const columns = pictures.length <= 4 ? 2 : 3
  const cell = Math.floor((width - 3 * (columns - 1)) / columns)
  return <View testID="attachment-gallery" style={{ gap: 6, width: '100%', maxWidth: 360 }} onLayout={event => { if (event.nativeEvent.layout.width) setAvailable(event.nativeEvent.layout.width) }}>
    {!!pictures.length && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 3, borderRadius: 14, overflow: 'hidden', width }}>
      {pictures.map(({ part, index }, at) => {
        const height = pictures.length === 1 ? Math.max(120, Math.min(width / aspect, 420)) : pictures.length === 3 && at === 0 ? width * 9 / 16 : cell
        return <Pressable key={index} accessibilityRole="button" accessibilityLabel={`Open ${name(part)}`} onPress={() => onOpen(index)}
          style={{ backgroundColor: color.fill, width: pictures.length === 1 || pictures.length === 3 && at === 0 ? width : cell, height, overflow: 'hidden' }}>
          <Thumbnail part={part} {...(pictures.length === 1 ? { onAspect: setAspect } : {})} />
          {new MediaType(part.mediaType).type === 'video' && <View pointerEvents="none" style={{ position: 'absolute', inset: 0, justifyContent: 'center', alignItems: 'center' }}><Ionicons name="play-circle" size={38} color="white" /></View>}
        </Pressable>
      })}
    </View>}
    {parts.map((part, index) => visual(part) ? null : new MediaType(part.mediaType).type === 'audio'
      ? <View key={index} style={{ padding: 8, backgroundColor: color.fill, borderRadius: 14 }}><AttachmentMedia part={part} /><Text numberOfLines={1} style={{ fontSize: 11, color: color.muted }}>{name(part)}</Text></View>
      : <ReferenceChip key={index} color={color} title={name(part)} detail={bytes(part)} icon={<FileIcon part={part} />}
        onOpen={() => onOpen(index)} hint="Open file preview" testID="file-attachment" />)}
  </View>
}

export function AttachmentViewer({ parts, index, onIndex, close, dock, onDock, environment, api }: {
  parts: readonly MediaPart[]; index: number; onIndex(index: number): void; close(): void; dock: boolean; onDock(): void; environment: Environment; api: Api
}) {
  const { color } = useTheme()
  const [error, setError] = useState('')
  const part = parts[index]!
  const dismiss = useDismiss(close, dock)
  const content = <View ref={dismiss} tabIndex={-1} style={{ flex: 1, backgroundColor: color.surface }} accessibilityViewIsModal={!dock} onAccessibilityEscape={close}>
    <View style={{ minHeight: 60, padding: 10, gap: 8, flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderColor: color.border }}>
      <FileIcon part={part} compact />
      <View style={{ flex: 1, minWidth: 0 }}><Text numberOfLines={1} ellipsizeMode="middle" style={{ color: color.ink, fontSize: 14, fontWeight: '600' }}>{name(part)}</Text><Text style={{ color: color.secondary, fontSize: 12 }}>{bytes(part)}</Text></View>
      <Button label="Download file" icon="download-outline" compact onPress={() => { setError(''); void environment.download(part, api).catch(() => setError('The file could not be downloaded')) }} />
      <Button label={dock ? 'Expand viewer' : 'Open in side dock'} icon={dock ? 'expand-outline' : 'albums-outline'} compact onPress={onDock} />
      <Button label="Close viewer" icon="close" compact onPress={close} />
    </View>
    <View style={{ flex: 1, minHeight: 0, padding: 12, justifyContent: 'center', alignItems: 'center' }}>
      <Pressable accessible={false} tabIndex={-1} testID="viewer-background" onPress={close} style={{position: 'absolute', inset: 0}} />
      <View pointerEvents="box-none" style={{width: '100%', height: '100%', minHeight: 0, alignItems: 'center', justifyContent: 'center'}}>
        <AttachmentMedia key={index} part={part} />
      </View>
    </View>
    {!!error && <Text accessibilityRole="alert" style={{ color: color.danger, padding: 12 }}>{error}</Text>}
    {parts.length > 1 && <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', padding: 10, gap: 14 }}>
      <Button label="Previous attachment" icon="chevron-back" compact disabled={index === 0} onPress={() => onIndex(index - 1)} />
      <Text style={{ color: color.muted, fontSize: 12 }}>{index + 1} / {parts.length}</Text>
      <Button label="Next attachment" icon="chevron-forward" compact disabled={index === parts.length - 1} onPress={() => onIndex(index + 1)} />
    </View>}
  </View>
  return dock ? content : <Modal title="File viewer" close={close} fullscreen>{content}</Modal>
}
